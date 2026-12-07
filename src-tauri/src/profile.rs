use crate::{
    error, load_json,
    location::{self, Selection, MARKER},
    write_json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Mutex;

const CHUNK: u64 = 256 * 1024;
const STAGING: &str = "NewWorld-tauri-import";

pub struct Paths {
    pub app_data: PathBuf,
    pub profile: PathBuf,
    pub default_profile: PathBuf,
    pub selection: Selection,
    pub native: PathBuf,
    location_problem: Option<String>,
    pending_in_electron: bool,
    migration: Mutex<()>,
    _lock: File,
}

impl Paths {
    pub fn new() -> std::io::Result<Self> {
        let mut app_data = dirs::config_dir()
            .ok_or_else(|| std::io::Error::other("Application data directory is unavailable"))?;
        if tauri::is_dev() {
            app_data = app_data.join("NewWorld-tauri-dev");
        }
        #[cfg(debug_assertions)]
        if let Some(test_dir) = std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA") {
            let test_dir = PathBuf::from(test_dir);
            if !test_dir.is_absolute() {
                return Err(std::io::Error::other(
                    "Test app data directory must be absolute",
                ));
            }
            app_data = test_dir;
        }
        let default_profile = app_data.join("NewWorld");
        let config_path = app_data.join("NewWorld-location.json");
        let config = load_json(&config_path);
        let legacy_profile = config["current"]
            .as_str()
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .unwrap_or_else(|| default_profile.clone());
        let pending_in_electron =
            !config["pending"].is_null() || (config.is_null() && config_path.exists());
        fs::create_dir_all(&app_data)?;
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(app_data.join("NewWorld-tauri.lock"))?;
        fs2::FileExt::try_lock_exclusive(&lock)?;
        let (selection, location_problem) =
            location::load(&app_data, legacy_profile, &default_profile)
                .map_err(std::io::Error::other)?;
        let profile = selection.root.clone();
        let native = selection.native();
        if native != profile && load_json(&native.join(MARKER))["status"] != "ready" {
            return Err(std::io::Error::other(
                "The moved Tauri profile could not be opened",
            ));
        }
        fs::create_dir_all(&native)?;
        Ok(Self {
            app_data,
            profile,
            default_profile,
            native,
            selection,
            location_problem,
            pending_in_electron,
            migration: Mutex::new(()),
            _lock: lock,
        })
    }

    pub fn storage(&self) -> Value {
        json!({
            "path": self.profile,
            "defaultPath": self.default_profile,
            "custom": self.profile != self.default_profile,
            "canMove": !cfg!(target_os = "macos"),
            "problem": self.location_problem,
        })
    }

    pub fn ready(&self) -> bool {
        !self.pending_in_electron && load_json(&self.native.join(MARKER))["status"] == "ready"
    }

    pub fn stage_legacy(&self, archive: &std::path::Path) -> Result<(), String> {
        let _guard = self.migration.lock().unwrap();
        let staging = self.native.join(STAGING);
        if self.pending_in_electron || self.native.join(MARKER).exists() {
            return Err("Invalid migration state".into());
        }
        if !staging.exists() {
            crate::legacy_reader::stage(archive, &self.profile, &staging)?;
        }
        Ok(())
    }

    pub fn migration_call(&self, method: &str, args: &[Value]) -> Result<Value, String> {
        let _guard = self.migration.lock().unwrap();
        let staging = self.native.join(STAGING);
        let marker = self.native.join(MARKER);
        let state = load_json(&marker);
        if self.pending_in_electron {
            return Err("pending-location".into());
        }
        if method == "legacyStatus" {
            match state["status"].as_str() {
                Some("ready") => return Ok(json!({ "status": "ready" })),
                Some("importing") => {}
                _ if marker.exists() => return Err("profile-marker".into()),
                _ if !staging.exists() => {
                    if ["IndexedDB", "Local Storage"]
                        .iter()
                        .any(|dir| self.profile.join(dir).exists())
                    {
                        return Ok(json!({ "status": "needs-staging" }));
                    }
                    write_json(&marker, &json!({ "status": "ready" }))?;
                    return Ok(json!({ "status": "ready" }));
                }
                _ => {}
            }
            let manifest = read_json(&staging.join("manifest.json"))?;
            if manifest["version"] != 1
                || !manifest["records"].is_u64()
                || !manifest["databases"].is_array()
            {
                return Err("legacy-manifest".into());
            }
            return Ok(json!({
                "status": if state["status"] == "importing" { "importing" } else { "staged" },
                "manifest": manifest,
            }));
        }
        if method == "legacyBegin" && !marker.exists() && staging.join("manifest.json").is_file() {
            write_json(&marker, &json!({ "status": "importing" }))?;
            return Ok(Value::Null);
        }
        if state["status"] != "importing" {
            return Err("Invalid migration request".into());
        }
        match (method, args) {
            ("legacyRecord", [index]) => {
                let index = index
                    .as_u64()
                    .filter(|index| *index < 10_000_000_000)
                    .ok_or("Invalid migration record")?;
                read_json(&staging.join(format!("record-{index}.json")))
            }
            ("legacyBytes", [id, offset, length]) => {
                let id = id
                    .as_str()
                    .and_then(|id| uuid::Uuid::parse_str(id).ok())
                    .ok_or("Invalid migration binary")?;
                let offset = offset.as_u64().ok_or("Invalid migration offset")?;
                let length = length
                    .as_u64()
                    .filter(|length| *length > 0 && *length <= CHUNK)
                    .ok_or("Invalid migration length")?;
                let file = staging.join(format!("binary-{id}"));
                if !fs::symlink_metadata(&file).map_err(error)?.is_file() {
                    return Err("Invalid migration binary".into());
                }
                let mut file = File::open(file).map_err(error)?;
                let mut bytes = vec![0; length as usize];
                file.seek(SeekFrom::Start(offset)).map_err(error)?;
                file.read_exact(&mut bytes).map_err(error)?;
                Ok(json!(STANDARD.encode(bytes)))
            }
            ("legacyFinish", []) => {
                write_json(&marker, &json!({ "status": "ready" }))?;
                if let Err(problem) = fs::remove_dir_all(&staging) {
                    eprintln!("Could not remove the migration staging directory: {problem}");
                }
                Ok(Value::Null)
            }
            _ => Err("Invalid migration request".into()),
        }
    }
}

fn read_json(path: &std::path::Path) -> Result<Value, String> {
    if !fs::symlink_metadata(path).map_err(error)?.is_file() {
        return Err("Invalid migration record".into());
    }
    serde_json::from_reader(File::open(path).map_err(error)?).map_err(error)
}
