use crate::{error, language::Languages, load_json, write_json, Paths};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

pub const MARKER: &str = "NewWorld-tauri-profile.json";
pub const WEB_DATA: &str = "tauri-webview";
const MOVE_FAILED: &str = "storageLocation.theLibraryCouldNotBeMovedItsOriginal";

#[derive(Clone, Serialize, Deserialize)]
pub struct Selection {
    pub root: PathBuf,
    // An existing Electron folder may already contain a library. Publish a new Tauri copy below
    // it and switch the pointer only after the copy is complete.
    snapshot: Option<Uuid>,
}

impl Selection {
    pub fn native(&self) -> PathBuf {
        match self.snapshot {
            Some(id) => self.root.join(format!("tauri-profile-{id}")),
            None => self.root.clone(),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Locations {
    current: Selection,
    pending: Option<Selection>,
    problem: Option<String>,
}

pub(crate) fn file(app_data: &Path) -> PathBuf {
    app_data.join("NewWorld-tauri-location.json")
}

fn valid_target(
    target: &Path,
    current: &Path,
    app_data: &Path,
    default: &Path,
) -> Result<(), &'static str> {
    if !target.is_absolute()
        || target.parent().is_none()
        || target.as_os_str().to_string_lossy().encode_utf16().count() > 240
    {
        return Err("storageLocation.chooseAValidFolder");
    }
    let physical = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let target_path = physical(target);
    let current = physical(current);
    if target_path == current {
        return Err("storageLocation.theLibraryIsAlreadyStoredHere");
    }
    if target_path.starts_with(&current) || current.starts_with(&target_path) {
        return Err("storageLocation.theNewLocationCannotBeInsideTheCurrent");
    }
    if target_path == physical(app_data) {
        return Err("storageLocation.chooseASeparateFolderNotTheRootUser");
    }
    if std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .is_some_and(|program| target_path.starts_with(physical(&program)))
    {
        return Err("storageLocation.theLibraryCannotBeStoredInTheNew");
    }
    if target.exists() {
        if !target.is_dir() {
            return Err("storageLocation.thisLocationIsNotAFolder");
        }
        let entries = fs::read_dir(target).map_err(|_| "storageLocation.chooseAValidFolder")?;
        let mut empty = true;
        let mut previous =
            target == default || target.join("IndexedDB").is_dir() || target.join(MARKER).is_file();
        for entry in entries {
            let entry = entry.map_err(|_| "storageLocation.chooseAValidFolder")?;
            empty = false;
            if entry
                .file_name()
                .to_string_lossy()
                .strip_prefix("tauri-profile-")
                .is_some_and(|id| Uuid::parse_str(id).is_ok())
                && load_json(&entry.path().join(MARKER))["status"] == "ready"
            {
                previous = true;
                break;
            }
        }
        if !empty && !previous {
            return Err("storageLocation.chooseAnEmptyFolderOrAPreviouslyUsed");
        }
    }
    Ok(())
}

pub(crate) fn copy_tree(source: &Path, target: &Path) -> std::io::Result<()> {
    fs::create_dir(target)?;
    for child in fs::read_dir(source)? {
        let child = child?;
        let kind = child.file_type()?;
        let destination = target.join(child.file_name());
        if kind.is_dir() {
            copy_tree(&child.path(), &destination)?;
        } else if kind.is_file() {
            fs::copy(child.path(), destination)?;
        } else if !matches!(
            child.file_name().to_str(),
            Some("SingletonCookie" | "SingletonLock" | "SingletonSocket")
        ) {
            return Err(std::io::Error::other(
                "Storage contains an unsupported filesystem entry",
            ));
        }
    }
    Ok(())
}

fn copy_profile(current: &Selection, next: &Selection) -> Result<(), String> {
    let source = current.native();
    let destination = next.native();
    let marker = load_json(&source.join(MARKER));
    if next.snapshot.is_none() || marker["status"] != "ready" {
        return Err("Invalid profile move".into());
    }
    // A pending move may be replayed after a crash. Never adopt a directory solely
    // because it contains a ready marker, or replace an unrelated destination.
    if destination.try_exists().map_err(error)? {
        return Err("Profile move destination already exists".into());
    }
    fs::create_dir_all(&next.root).map_err(error)?;
    let stage = tempfile::Builder::new()
        .prefix(".new-world-tauri-move-")
        .tempdir_in(&next.root)
        .map_err(error)?;
    let web_data = source.join(WEB_DATA);
    if !fs::symlink_metadata(&web_data).map_err(error)?.is_dir() {
        return Err("Invalid WebView storage directory".into());
    }
    copy_tree(&web_data, &stage.path().join(WEB_DATA)).map_err(error)?;
    let dictionaries = source.join("Dictionaries");
    if dictionaries.try_exists().map_err(error)? {
        copy_tree(&dictionaries, &stage.path().join("Dictionaries")).map_err(error)?;
    }
    for name in [
        "NewWorld-ai-providers.json",
        "NewWorld-tauri-ai-providers.json",
        "Custom Dictionary.txt",
        "Custom Dictionary.txt.backup",
    ] {
        if source.join(name).try_exists().map_err(error)? {
            fs::copy(source.join(name), stage.path().join(name)).map_err(error)?;
        }
    }
    write_json(&stage.path().join(MARKER), &marker)?;
    fs::rename(stage.path(), destination).map_err(error)?;
    let source_migration = current.root.join("NewWorld-migration");
    let target_migration = next.root.join("NewWorld-migration");
    for name in ["macos-credentials.json", "windows-credentials.json"] {
        let source_file = source_migration.join(name);
        if fs::symlink_metadata(&source_file).is_ok_and(|metadata| metadata.is_file()) {
            let target_file = target_migration.join(name);
            if !target_file.try_exists().map_err(error)? {
                fs::create_dir_all(&target_migration).map_err(error)?;
                let bytes = fs::read(&source_file).map_err(error)?;
                crate::write_atomic(&target_file, &bytes)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&target_file, fs::Permissions::from_mode(0o600))
                        .map_err(error)?;
                }
            }
        }
    }
    Ok(())
}

pub fn load(
    app_data: &Path,
    legacy_root: PathBuf,
    default: &Path,
) -> Result<(Selection, Option<String>), String> {
    let file = file(app_data);
    let mut locations: Locations = match fs::read(&file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(error)?,
        Err(problem) if problem.kind() == std::io::ErrorKind::NotFound => {
            return Ok((
                Selection {
                    root: legacy_root,
                    snapshot: None,
                },
                None,
            ));
        }
        Err(problem) => return Err(error(problem)),
    };
    if !locations.current.root.is_absolute() {
        return Err("Invalid Tauri storage location".into());
    }
    let marker = load_json(&locations.current.native().join(MARKER));
    if marker["status"] != "ready"
        && !(locations.current.snapshot.is_none() && marker["status"] == "importing")
    {
        return Err(format!(
            "The saved library could not be opened at {}",
            locations.current.root.display()
        ));
    }
    // Older Mac builds used WebKit's managed store until the first local copy.
    if marker["status"] == "ready"
        && (!cfg!(target_os = "macos") || marker["localWebKitStorage"] == true)
        && !locations.current.native().join(WEB_DATA).is_dir()
    {
        return Err("The saved WebView library directory is unavailable".into());
    }
    if let Some(next) = locations.pending.take() {
        let result = valid_target(&next.root, &locations.current.root, app_data, default)
            .map_err(str::to_owned)
            .and_then(|_| copy_profile(&locations.current, &next));
        match result {
            Ok(()) => {
                locations.current = next;
                locations.problem = None;
            }
            Err(problem) => {
                eprintln!("Could not change storage location: {problem}");
                locations.problem = Some(MOVE_FAILED.into());
            }
        }
        write_json(&file, &serde_json::to_value(&locations).map_err(error)?)?;
    }
    Ok((locations.current, locations.problem))
}

pub fn remember_initial(app_data: &Path, selection: &Selection) -> Result<(), String> {
    let path = file(app_data);
    if matches!(fs::symlink_metadata(&path), Err(problem) if problem.kind() == std::io::ErrorKind::NotFound)
    {
        let locations = Locations {
            current: selection.clone(),
            pending: None,
            problem: None,
        };
        write_json(&path, &serde_json::to_value(locations).map_err(error)?)?;
    }
    Ok(())
}

pub fn schedule(window: &WebviewWindow, reset: bool) -> Result<Value, String> {
    let paths = window.state::<Paths>();
    let language = window.state::<Languages>();
    let selected = if reset {
        if paths.profile == paths.default_profile {
            return Ok(Value::Null);
        }
        paths.default_profile.clone()
    } else {
        let Some(picked) = window
            .dialog()
            .file()
            .set_parent(window)
            .set_title(language.message("storage.changeLocation"))
            .set_directory(&paths.profile)
            .blocking_pick_folder()
        else {
            return Ok(Value::Null);
        };
        picked
            .into_path()
            .map_err(error)?
            .canonicalize()
            .map_err(error)?
    };
    valid_target(
        &selected,
        &paths.profile,
        &paths.app_data,
        &paths.default_profile,
    )
    .map_err(|key| language.message(key))?;
    let pending = Selection {
        root: selected.clone(),
        snapshot: Some(Uuid::new_v4()),
    };
    let value = Locations {
        current: paths.selection.clone(),
        pending: Some(pending),
        problem: None,
    };
    write_json(
        &file(&paths.app_data),
        &serde_json::to_value(value).map_err(error)?,
    )?;
    Ok(json!({ "path": selected, "custom": selected != paths.default_profile, "restart": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_a_missing_library_without_consuming_the_pending_move() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path();
        let default = app_data.join("NewWorld");
        let custom = app_data.join("custom library");
        let target = app_data.join("target");
        let locations = Locations {
            current: Selection {
                root: custom.clone(),
                snapshot: None,
            },
            pending: Some(Selection {
                root: target.clone(),
                snapshot: Some(Uuid::new_v4()),
            }),
            problem: None,
        };
        let config = file(app_data);
        write_json(&config, &serde_json::to_value(&locations).unwrap()).unwrap();
        let saved = fs::read(&config).unwrap();

        assert!(load(app_data, default.clone(), &default).is_err());
        assert_eq!(fs::read(&config).unwrap(), saved);
        assert!(!default.exists());
        assert!(!custom.exists());
        assert!(!target.exists());

        fs::create_dir(&custom).unwrap();
        write_json(
            &custom.join(MARKER),
            &json!({ "status": "ready", "localWebKitStorage": true }),
        )
        .unwrap();
        // A marker alone is not a library. Do not publish an empty copy.
        assert!(load(app_data, default.clone(), &default).is_err());
        assert_eq!(fs::read(&config).unwrap(), saved);
        fs::create_dir(custom.join(WEB_DATA)).unwrap();
        fs::write(custom.join(WEB_DATA).join("book"), b"original").unwrap();
        let (selected, problem) = load(app_data, default.clone(), &default).unwrap();
        assert_eq!(
            fs::read(selected.native().join(WEB_DATA).join("book")).unwrap(),
            b"original"
        );
        assert_eq!(selected.root, target);
        assert!(problem.is_none());
        assert!(selected.native().join(MARKER).exists());
        assert!(custom.join(MARKER).exists());
    }

    #[test]
    fn preserves_unrecovered_legacy_credentials_when_moving_library() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path();
        let default = app_data.join("NewWorld");
        let target = app_data.join("moved");
        fs::create_dir_all(default.join(WEB_DATA)).unwrap();
        fs::create_dir_all(default.join("NewWorld-migration")).unwrap();
        fs::write(
            default.join("NewWorld-migration/macos-credentials.json"),
            b"{\"version\":1}",
        )
        .unwrap();
        write_json(&default.join(MARKER), &json!({ "status": "ready" })).unwrap();

        let current = Selection {
            root: default,
            snapshot: None,
        };
        let next = Selection {
            root: target.clone(),
            snapshot: Some(Uuid::new_v4()),
        };
        copy_profile(&current, &next).unwrap();
        assert_eq!(
            fs::read(target.join("NewWorld-migration/macos-credentials.json")).unwrap(),
            b"{\"version\":1}"
        );
    }
}
