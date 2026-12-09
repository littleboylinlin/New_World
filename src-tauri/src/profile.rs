use crate::{
    error, load_json,
    location::{self, Selection, MARKER},
    migration::{Snapshot, EXPORT},
    write_json,
};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::path::PathBuf;
use std::sync::Mutex;

pub struct Paths {
    pub app_data: PathBuf,
    pub profile: PathBuf,
    pub default_profile: PathBuf,
    pub selection: Selection,
    pub native: PathBuf,
    location_problem: Option<String>,
    pending_in_electron: bool,
    migration: Mutex<Option<Snapshot>>,
    preference_writer: String,
    _lock: File,
}

impl Paths {
    pub fn new() -> std::io::Result<Self> {
        let mut app_data = dirs::config_dir()
            .ok_or_else(|| std::io::Error::other("Application data directory is unavailable"))?;
        if tauri::is_dev() {
            app_data = app_data.join("NewWorld-tauri-dev");
        }
        #[cfg(any(
            debug_assertions,
            all(target_os = "macos", feature = "macos-benchmark")
        ))]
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
        let pending_in_electron =
            pending_in_electron && load_json(&native.join(MARKER))["status"] != "ready";
        Ok(Self {
            app_data,
            profile,
            default_profile,
            native,
            selection,
            location_problem,
            pending_in_electron,
            migration: Mutex::new(None),
            preference_writer: uuid::Uuid::new_v4().to_string(),
            _lock: lock,
        })
    }

    pub fn storage(&self) -> Value {
        json!({
            "path": self.profile,
            "defaultPath": self.default_profile,
            "custom": self.profile != self.default_profile,
            "problem": self.location_problem,
        })
    }

    pub fn ready(&self) -> bool {
        !self.pending_in_electron && load_json(&self.native.join(MARKER))["status"] == "ready"
    }

    pub fn migration_call(&self, method: &str, args: &[Value]) -> Result<Value, String> {
        let mut snapshot = self.migration.lock().map_err(error)?;
        let marker = self.native.join(MARKER);
        let mut state = load_json(&marker);
        if self.pending_in_electron {
            return Err("pending-location".into());
        }
        if method == "legacyStatus" {
            let export = self.profile.join(EXPORT);
            match state["status"].as_str() {
                Some("ready") => {
                    location::remember_initial(&self.app_data, &self.selection)?;
                    return Ok(json!({
                        "status": "ready",
                        "preferenceReceipt": state.get("pendingPreferences").map(|_| &state["importedSha256"]),
                    }));
                }
                Some("importing") => {}
                _ if marker.exists() => return Err("profile-marker".into()),
                _ if matches!(fs::symlink_metadata(&export), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
                    && !["IndexedDB", "Local Storage", "NewWorld-tauri-import"]
                        .iter()
                        .any(|dir| self.profile.join(dir).exists()) =>
                {
                    location::remember_initial(&self.app_data, &self.selection)?;
                    let mut ready = json!({ "status": "ready" });
                    if cfg!(target_os = "macos") {
                        ready["localWebKitStorage"] = true.into();
                    }
                    write_json(&marker, &ready)?;
                    return Ok(json!({ "status": "ready" }));
                }
                _ => {}
            }
            *snapshot = None;
            if matches!(fs::symlink_metadata(&export), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
            {
                return Err("legacy-export-missing".into());
            }
            let verified = Snapshot::open(&export).map_err(|problem| {
                eprintln!("Could not verify the migration export: {problem}");
                "legacy-export-invalid"
            })?;
            let result = json!({
                "status": if state["status"] == "importing" { "importing" } else { "staged" },
                "manifest": verified.manifest,
            });
            *snapshot = Some(verified);
            return Ok(result);
        }

        if let ("legacyPreferences", [Value::Bool(has_receipt)]) = (method, args) {
            let Some(preferences) = state.get_mut("pendingPreferences") else {
                return Ok(Value::Null);
            };
            // A reload can see Local Storage writes before the WebView has committed them to disk.
            let from_previous_process = preferences["writer"] != self.preference_writer;
            if *has_receipt {
                if from_previous_process {
                    state
                        .as_object_mut()
                        .ok_or("Invalid migration marker")?
                        .remove("pendingPreferences");
                    write_json(&marker, &state)?;
                }
                return Ok(Value::Null);
            }
            if from_previous_process {
                preferences["writer"] = json!(self.preference_writer);
                write_json(&marker, &state)?;
            }
            return Ok(state["pendingPreferences"]["entries"].take());
        }

        let verified = snapshot
            .as_mut()
            .ok_or("Migration export has not been verified")?;
        if method == "legacyBegin" && !marker.exists() {
            write_json(&marker, &json!({ "status": "importing" }))?;
            return Ok(Value::Null);
        }
        if state["status"] != "importing" {
            return Err("Invalid migration request".into());
        }
        match (method, args) {
            ("legacyRecord", [index]) => {
                verified.row(index.as_u64().ok_or("Invalid migration record")?)
            }
            ("legacyBytes", [id, offset, length]) => {
                let id = id
                    .as_str()
                    .and_then(|id| uuid::Uuid::parse_str(id).ok())
                    .ok_or("Invalid migration binary")?;
                let offset = offset.as_u64().ok_or("Invalid migration offset")?;
                let length = length.as_u64().ok_or("Invalid migration length")?;
                verified.bytes(id, offset, length)
            }
            ("legacyFinish", []) => {
                location::remember_initial(&self.app_data, &self.selection)?;
                let mut ready = json!({ "status": "ready", "importedSha256": verified.checksum });
                if cfg!(target_os = "macos") {
                    ready["localWebKitStorage"] = true.into();
                }
                #[cfg(target_os = "macos")]
                if let Some(state @ ("on" | "off" | "approval")) =
                    verified.manifest["macosLoginItem"].as_str()
                {
                    ready["macosLoginItem"] = json!(state);
                }
                let receipt = if verified.manifest["local"]
                    .as_array()
                    .is_some_and(|entries| !entries.is_empty())
                {
                    ready["pendingPreferences"] = json!({
                        "writer": self.preference_writer,
                        "entries": verified.manifest["local"],
                    });
                    json!(verified.checksum)
                } else {
                    Value::Null
                };
                write_json(&marker, &ready)?;
                *snapshot = None;
                Ok(receipt)
            }
            _ => Err("Invalid migration request".into()),
        }
    }
}
