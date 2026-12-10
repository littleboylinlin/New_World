use crate::files::{file_name, has_extension, Transfers, WriteKind};
use crate::{error, language::Languages, shell};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

const LIMIT: u64 = 512 * 1024 * 1024;

#[derive(Default)]
pub struct Projects(Mutex<HashMap<Uuid, PathBuf>>);

pub fn queue(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    let Some(projects) = app.try_state::<Projects>() else {
        return;
    };
    let mut pending = projects.0.lock().unwrap();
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
    match method {
        "readProject" => {
            let token = first
                .as_str()
                .and_then(|token| Uuid::parse_str(token).ok())
                .ok_or("Invalid project request")?;
            let path = window
                .state::<Projects>()
                .0
                .lock()
                .unwrap()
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
            let mut path = selection.into_path().map_err(error)?;
            if path.extension().is_none() {
                path.set_extension("newworld");
            }
            if !has_extension(&path, "newworld") {
                return Err("Invalid project filename".into());
            }
            transfers.write(owner, path, size, LIMIT, WriteKind::Project)
        }
        "finishProject" => {
            transfers.finish(owner, first, WriteKind::Project, |_| Ok(()))?;
            Ok(json!(true))
        }
        _ => Err("Invalid project request".into()),
    }
}
