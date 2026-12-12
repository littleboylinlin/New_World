use crate::{
    error, load_json,
    location::{self, Selection, MARKER},
    migration::{Snapshot, EXPORT},
    write_json,
};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

pub struct Paths {
    pub app_data: PathBuf,
    pub profile: PathBuf,
    pub default_profile: PathBuf,
    pub selection: Selection,
    pub native: PathBuf,
    location_problem: Option<String>,
    pending_in_electron: AtomicBool,
    ready_cached: AtomicBool,
    pending_preferences: AtomicBool,
    migration: Mutex<Option<Snapshot>>,
    preference_writer: String,
    _lock: File,
}

fn initial_location(
    app_data: &std::path::Path,
    default: &std::path::Path,
) -> std::io::Result<(PathBuf, bool)> {
    // Once Tauri owns a location, a later Electron move must not redirect or block it.
    if location::file(app_data).try_exists()? {
        return Ok((default.to_owned(), false));
    }
    let bytes = match fs::read(app_data.join("NewWorld-location.json")) {
        Ok(bytes) => bytes,
        Err(problem) if problem.kind() == std::io::ErrorKind::NotFound => {
            return Ok((default.to_owned(), false))
        }
        Err(problem) => return Err(problem),
    };
    let config: Value = serde_json::from_slice(&bytes)?;
    let root = config["current"]
        .as_str()
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| std::io::Error::other("Invalid Electron library location"))?;
    if root != default && !fs::metadata(&root)?.is_dir() {
        return Err(std::io::Error::other("Invalid Electron library directory"));
    }
    Ok((root, !config["pending"].is_null()))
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
        fs::create_dir_all(&app_data)?;
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(app_data.join("NewWorld-tauri.lock"))?;
        fs2::FileExt::try_lock_exclusive(&lock)?;
        let (legacy_profile, pending_in_electron) = initial_location(&app_data, &default_profile)?;
        let (selection, location_problem) =
            location::load(&app_data, legacy_profile, &default_profile)
                .map_err(std::io::Error::other)?;
        let profile = selection.root.clone();
        let native = selection.native();
        fs::create_dir_all(&native)?;
        let marker = load_json(&native.join(MARKER));
        let ready = marker["status"] == "ready";
        let pending_in_electron = pending_in_electron && !ready;
        let pending_preferences = marker.get("pendingPreferences").is_some();
        Ok(Self {
            app_data,
            profile,
            default_profile,
            native,
            selection,
            location_problem,
            pending_in_electron: AtomicBool::new(pending_in_electron),
            ready_cached: AtomicBool::new(ready),
            pending_preferences: AtomicBool::new(pending_preferences),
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
        !self.pending_in_electron.load(Ordering::Acquire)
            && self.ready_cached.load(Ordering::Acquire)
    }

    pub fn has_pending_preferences(&self) -> bool {
        self.pending_preferences.load(Ordering::Acquire)
    }

    fn fresh_profile(&self) -> Result<bool, String> {
        if self.profile != self.default_profile {
            return Ok(false);
        }
        for name in [
            "IndexedDB",
            "Local Storage",
            "NewWorld-tauri-import",
            "NewWorld-migration",
        ] {
            if self.profile.join(name).try_exists().map_err(error)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    pub fn migration_call(&self, method: &str, args: &[Value]) -> Result<Value, String> {
        let mut snapshot = self.migration.lock().map_err(error)?;
        let marker = self.native.join(MARKER);
        let mut state = load_json(&marker);
        if self.pending_in_electron.load(Ordering::Acquire) {
            if method == "legacyStatus" {
                match initial_location(&self.app_data, &self.default_profile) {
                    Ok((root, false)) if root == self.profile => {
                        self.pending_in_electron.store(false, Ordering::Release);
                    }
                    Ok((_, false)) => return Err("pending-location-relaunch".into()),
                    _ => return Err("pending-location".into()),
                }
            } else {
                return Err("pending-location".into());
            }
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
                _ if marker.try_exists().map_err(error)? => return Err("profile-marker".into()),
                _ if self.fresh_profile()? => {
                    let mut ready = json!({ "status": "ready" });
                    if cfg!(target_os = "macos") {
                        ready["localWebKitStorage"] = true.into();
                    }
                    write_json(&marker, &ready)?;
                    self.ready_cached.store(true, Ordering::Release);
                    self.pending_preferences.store(false, Ordering::Release);
                    location::remember_initial(&self.app_data, &self.selection)?;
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
                    self.pending_preferences.store(false, Ordering::Release);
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
        if method == "legacyBegin" && !marker.try_exists().map_err(error)? {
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
                verified
                    .confirm_current(&self.profile.join(EXPORT))
                    .map_err(|_| "legacy-export-invalid")?;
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
                let has_pending_prefs = verified
                    .manifest["local"]
                    .as_array()
                    .is_some_and(|entries| !entries.is_empty());
                let receipt = if has_pending_prefs {
                    ready["pendingPreferences"] = json!({
                        "writer": self.preference_writer,
                        "entries": verified.manifest["local"],
                    });
                    json!(verified.checksum)
                } else {
                    Value::Null
                };
                write_json(&marker, &ready)?;
                self.ready_cached.store(true, Ordering::Release);
                self.pending_preferences
                    .store(has_pending_prefs, Ordering::Release);
                location::remember_initial(&self.app_data, &self.selection)?;
                *snapshot = None;
                Ok(receipt)
            }
            _ => Err("Invalid migration request".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_missing_or_corrupt_legacy_locations_until_tauri_has_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let default = root.join("NewWorld");
        let external = root.join("external");
        let path = root.join("NewWorld-location.json");
        fs::write(&path, "{").unwrap();
        assert!(initial_location(root, &default).is_err());
        write_json(&path, &json!({"current": "relative"})).unwrap();
        assert!(initial_location(root, &default).is_err());
        write_json(&path, &json!({"current": external})).unwrap();
        assert!(initial_location(root, &default).is_err());
        assert!(!external.exists() && !default.exists());
        fs::create_dir(&external).unwrap();
        assert_eq!(initial_location(root, &default).unwrap(), (external, false));
        fs::write(location::file(root), "{}").unwrap();
        fs::write(&path, "{").unwrap();
        assert_eq!(initial_location(root, &default).unwrap(), (default, false));
    }

    #[test]
    fn rechecks_pending_electron_location_on_retry() {
        let dir = tempfile::tempdir().unwrap();
        let app_data = dir.path();
        let default = app_data.join("NewWorld");
        let moved = app_data.join("Moved");
        fs::create_dir_all(&default).unwrap();
        fs::create_dir_all(&moved).unwrap();
        let lock = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(app_data.join("NewWorld-tauri.lock"))
            .unwrap();
        let native = default.join("tauri-webview");
        fs::create_dir_all(&native).unwrap();
        let (selection, _) = location::load(app_data, default.clone(), &default).unwrap();
        let paths = Paths {
            app_data: app_data.to_path_buf(),
            profile: default.clone(),
            default_profile: default.clone(),
            selection,
            native,
            location_problem: None,
            pending_in_electron: AtomicBool::new(true),
            ready_cached: AtomicBool::new(false),
            pending_preferences: AtomicBool::new(false),
            migration: Mutex::new(None),
            preference_writer: "test".into(),
            _lock: lock,
        };
        let config = app_data.join("NewWorld-location.json");
        write_json(
            &config,
            &json!({"current": default, "pending": {"from": default, "to": moved}}),
        )
        .unwrap();
        assert_eq!(
            paths.migration_call("legacyStatus", &[]).unwrap_err(),
            "pending-location"
        );

        write_json(&config, &json!({"current": moved, "pending": null})).unwrap();
        assert_eq!(
            paths.migration_call("legacyStatus", &[]).unwrap_err(),
            "pending-location-relaunch"
        );

        write_json(&config, &json!({"current": default, "pending": null})).unwrap();
        assert_eq!(
            paths.migration_call("legacyStatus", &[]).unwrap(),
            json!({ "status": "ready" })
        );
        assert!(!paths.pending_in_electron.load(Ordering::Acquire));
    }
}
