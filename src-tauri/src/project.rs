use crate::files::{file_name, has_extension, Transfers, WriteKind};
use crate::{error, language::Languages, shell};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tempfile::NamedTempFile;
use uuid::Uuid;

const LIMIT: u64 = 512 * 1024 * 1024;

const CHANGED: &str = "Selected project changed";

// The main and story windows can export at the same time. Serialize only the
// final recheck and replacement, never the picker, confirmation or transfer.
static REPLACING: Mutex<()> = Mutex::new(());

#[derive(PartialEq)]
struct FileStamp {
    size: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

impl FileStamp {
    fn new(info: Metadata) -> io::Result<Self> {
        if !info.is_file() || info.len() > LIMIT {
            return Err(io::Error::other(CHANGED));
        }
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Ok(Self {
            size: info.len(),
            modified: info.modified()?,
            created: info.created().ok(),
            #[cfg(unix)]
            identity: (info.dev(), info.ino(), info.ctime(), info.ctime_nsec()),
        })
    }
}

#[derive(PartialEq)]
pub(crate) struct Replacement {
    stamp: FileStamp,
    digest: [u8; 32],
}

// Only ordinary files can be explicitly replaced. Stream a bounded read even
// if the selected file grows during verification.
fn existing(path: &Path) -> io::Result<Option<Replacement>> {
    let stamp = match fs::symlink_metadata(path) {
        Ok(info) => FileStamp::new(info)?,
        Err(cause) if cause.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(cause) => return Err(cause),
    };
    let file = File::open(path)?;
    if FileStamp::new(file.metadata()?)? != stamp {
        return Err(io::Error::other(CHANGED));
    }
    let mut digest = Sha256::new();
    let bytes = io::copy(&mut file.take(LIMIT + 1), &mut digest)?;
    if bytes != stamp.size || FileStamp::new(fs::symlink_metadata(path)?)? != stamp {
        return Err(io::Error::other(CHANGED));
    }
    Ok(Some(Replacement {
        stamp,
        digest: digest.finalize().into(),
    }))
}

fn begin_export(
    transfers: &Transfers,
    owner: &str,
    mut path: PathBuf,
    size: u64,
    approve: impl FnOnce(&Path) -> bool,
) -> Result<Value, String> {
    let inferred = path.extension().is_none();
    if inferred {
        path.set_extension("newworld");
    }
    if !has_extension(&path, "newworld") {
        return Err("Invalid project filename".into());
    }
    // The OS confirmed only the name shown in its picker. Adding an extension
    // changes that name, so even an existing empty file is out of scope.
    let previous = if inferred {
        if !matches!(fs::symlink_metadata(&path), Err(e) if e.kind() == io::ErrorKind::NotFound) {
            return Err(CHANGED.into());
        }
        None
    } else {
        existing(&path).map_err(|_| CHANGED)?
    };
    if previous.is_some() && !approve(&path) {
        return Ok(Value::Null);
    }
    transfers.write_project(owner, path, size, LIMIT, previous)
}

pub(crate) fn publish(
    file: NamedTempFile,
    path: &Path,
    previous: Option<Replacement>,
) -> Result<(), String> {
    if let Some(expected) = previous {
        let _guard = crate::lock(&REPLACING);
        if existing(path).map_err(|_| CHANGED)? != Some(expected) {
            return Err(CHANGED.into());
        }
        file.persist(path).map_err(error)?;
    } else {
        // A new file may appear at any point during the transfer, including
        // after a successful existence check. The OS enforces this condition.
        file.persist_noclobber(path).map_err(|cause| {
            if cause.error.kind() == io::ErrorKind::AlreadyExists {
                CHANGED.to_owned()
            } else {
                error(cause)
            }
        })?;
    }
    Ok(())
}

#[derive(Default)]
pub struct Projects(Mutex<HashMap<Uuid, PathBuf>>);

pub fn queue(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    let Some(projects) = app.try_state::<Projects>() else {
        return;
    };
    let mut pending = crate::lock(&projects.0);
    for path in paths {
        if pending.len() == 8 {
            break;
        }
        if has_extension(&path, "newworld") && !pending.values().any(|known| *known == path) {
            let token = Uuid::new_v4();
            pending.insert(token, path);
            shell::command(
                app,
                json!({ "type": "project", "token": token.to_string() }),
                true,
            );
        }
    }
}

pub fn paths<'a>(args: impl IntoIterator<Item = &'a str>, cwd: &Path) -> Vec<PathBuf> {
    args.into_iter()
        .filter(|arg| !arg.starts_with('-'))
        .map(|arg| cwd.join(arg))
        .collect()
}

pub fn call(window: &WebviewWindow, method: &str, args: &[Value]) -> Result<Value, String> {
    let lang = window.state::<Languages>();
    let transfers = window.state::<Transfers>();
    let first = args.first().unwrap_or(&Value::Null);
    let owner = window.label();
    let report = |problem: String| {
        if problem == CHANGED {
            lang.message("webFolder.destinationChanged")
        } else {
            problem
        }
    };
    match method {
        "readProject" => {
            let token = first
                .as_str()
                .and_then(|token| Uuid::parse_str(token).ok())
                .ok_or("Invalid project request")?;
            let path = crate::lock(&window.state::<Projects>().0)
                .remove(&token)
                .ok_or("Invalid project request")?;
            transfers.read(owner, &path, LIMIT)
        }
        "openProject" => {
            let selection = window
                .dialog()
                .file()
                .set_parent(window)
                .set_title(lang.message("project.import"))
                .add_filter("New_World", &["newworld"])
                .blocking_pick_file();
            let Some(selection) = selection else {
                return Ok(Value::Null);
            };
            let path = selection.into_path().map_err(error)?;
            if !has_extension(&path, "newworld") {
                return Err("Invalid project filename".into());
            }
            transfers.read(owner, &path, LIMIT)
        }
        "saveProject" => {
            let filename = file_name(first, 255, "New_World.newworld")?;
            let size = args
                .get(1)
                .and_then(Value::as_u64)
                .filter(|size| *size > 0 && *size <= LIMIT)
                .ok_or("Invalid project size")?;
            let mut dialog = window
                .dialog()
                .file()
                .set_parent(window)
                .set_title(lang.message("project.export"))
                .set_file_name(filename)
                .add_filter("New_World", &["newworld"]);
            if let Some(documents) = dirs::document_dir() {
                dialog = dialog.set_directory(documents);
            }
            let Some(selection) = dialog.blocking_save_file() else {
                return Ok(Value::Null);
            };
            let path = selection.into_path().map_err(error)?;
            begin_export(&transfers, owner, path, size, |target| {
                window
                    .dialog()
                    .message(format!(
                        "{}\n\n{}",
                        target.display(),
                        lang.message("project.replaceNativeHelp")
                    ))
                    .parent(window)
                    .title(lang.message("webFolder.replaceTitle"))
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        lang.message("webFolder.replaceAction"),
                        lang.message("common.cancel"),
                    ))
                    .blocking_show()
            })
            .map_err(report)
        }
        "finishProject" => {
            transfers
                .finish(owner, first, WriteKind::Project, |_| Ok(()))
                .map_err(report)?;
            Ok(json!(true))
        }
        _ => Err("Invalid project request".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};

    fn commit(transfers: &Transfers, ticket: &Value, bytes: &[u8]) -> Result<PathBuf, String> {
        transfers.call(
            "main",
            "fileWrite",
            &[ticket.clone(), json!(STANDARD.encode(bytes))],
        )?;
        transfers.finish("main", ticket, WriteKind::Project, |_| Ok(()))
    }

    #[test]
    fn adding_a_suffix_does_not_authorize_replacing_a_different_path() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("书稿");
        let destination = path.with_extension("newworld");
        let transfers = Transfers::default();
        fs::write(&destination, b"only copy").unwrap();
        assert!(
            begin_export(&transfers, "main", path.clone(), 3, |_| panic!(
                "inferred destination"
            ))
            .is_err()
        );
        assert_eq!(fs::read(&destination).unwrap(), b"only copy");
        fs::remove_file(&destination).unwrap();
        let ticket =
            begin_export(&transfers, "main", path.clone(), 3, |_| panic!("new path")).unwrap();
        fs::write(&destination, b"late copy").unwrap();
        assert!(commit(&transfers, &ticket, b"new").is_err());
        assert_eq!(fs::read(&destination).unwrap(), b"late copy");
        fs::remove_file(&destination).unwrap();
        let ticket =
            begin_export(&transfers, "main", path.clone(), 3, |_| panic!("new path")).unwrap();
        assert_eq!(commit(&transfers, &ticket, b"new").unwrap(), destination);
        assert_eq!(fs::read(&destination).unwrap(), b"new");
        assert!(!path.exists());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn project_publication_requires_the_same_explicitly_confirmed_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("稿件.NEWworld");
        let transfers = Transfers::default();
        let ticket =
            begin_export(&transfers, "main", path.clone(), 6, |_| panic!("new path")).unwrap();
        fs::write(&path, b"before").unwrap();
        assert!(commit(&transfers, &ticket, b"export").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"before");
        let cancel = begin_export(&transfers, "main", path.clone(), 6, |selected| {
            assert_eq!(selected, path.as_path());
            false
        })
        .unwrap();
        assert!(cancel.is_null());
        assert_eq!(fs::read(&path).unwrap(), b"before");
        let stale = begin_export(&transfers, "main", path.clone(), 6, |selected| {
            fs::write(selected, b"edited").unwrap();
            true
        })
        .unwrap();
        assert!(commit(&transfers, &stale, b"export").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"edited");

        let accepted = begin_export(&transfers, "main", path.clone(), 6, |_| true).unwrap();
        let other = begin_export(&transfers, "main", path.clone(), 6, |_| true).unwrap();
        commit(&transfers, &accepted, b"saved!").unwrap();
        assert!(commit(&transfers, &other, b"second").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"saved!");
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn project_symbolic_links_are_never_replaced() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("link.newworld");
        let real = folder.path().join("real.newworld");
        fs::write(&real, b"keep").unwrap();
        std::os::unix::fs::symlink(&real, &path).unwrap();
        assert!(
            begin_export(&Transfers::default(), "main", path.clone(), 4, |_| panic!(
                "symlink"
            ))
            .is_err()
        );
        assert!(path.is_symlink());
        assert_eq!(fs::read(real).unwrap(), b"keep");
    }
}
