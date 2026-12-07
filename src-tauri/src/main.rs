#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod language;
mod shell;

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{Manager, WebviewWindow};

struct Paths {
    app_data: PathBuf,
    profile: PathBuf,
}

impl Paths {
    fn new() -> std::io::Result<Self> {
        let app_data = if cfg!(debug_assertions) && !cfg!(feature = "custom-protocol") {
            dirs::config_dir().map(|dir| dir.join("NewWorld-tauri-dev"))
        } else {
            dirs::config_dir()
        }
        .ok_or_else(|| std::io::Error::other("Application data directory is unavailable"))?;
        let profile = app_data.join("NewWorld");
        fs::create_dir_all(&profile)?;
        Ok(Self { app_data, profile })
    }
}

fn load_json(path: &Path) -> Value {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null)
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(value).map_err(error)?;
    bytes.push(b'\n');
    write_atomic(path, &bytes)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let parent = path.parent().ok_or("Invalid file path")?;
    fs::create_dir_all(parent).map_err(error)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    temp.write_all(bytes).map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    temp.persist(path).map_err(error)?;
    Ok(())
}

fn error(problem: impl std::fmt::Display) -> String {
    problem.to_string()
}

#[tauri::command]
async fn desktop_call(
    window: WebviewWindow,
    method: String,
    args: Vec<Value>,
) -> Result<Value, String> {
    let arg = args.first().unwrap_or(&Value::Null);
    let main = window.label() == "main";
    match method.as_str() {
        "getLanguage" => Ok(window.state::<language::Languages>().current()),
        "setLanguage" if main => window.state::<language::Languages>().activate(arg),
        "getStorageLocation" if main => {
            let paths = window.state::<Paths>();
            Ok(json!({ "path": paths.profile, "defaultPath": paths.profile, "custom": false }))
        }
        "reportReady" => {
            shell::report_ready(&window);
            Ok(Value::Null)
        }
        "getCloseBehavior"
        | "startDragging"
        | "setCloseBehavior"
        | "setWindowTheme"
        | "minimizeWindow"
        | "toggleMaximizeWindow"
        | "closeWindow"
        | "isMaximized"
        | "isFullScreen"
        | "exitFullScreen"
        | "closeResult"
        | "reloadForLanguage"
            if main =>
        {
            shell::call(&window, &method, arg)
        }
        _ => Err("Desktop operation is unavailable for this window".into()),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![desktop_call])
        .setup(|app| {
            let paths = Paths::new()?;
            let languages = language::Languages::new(&paths.app_data)?;
            app.manage(shell::Shell::new(&paths.app_data));
            app.manage(languages);
            app.manage(paths);
            shell::open_main(app.handle(), true)?;
            Ok(())
        })
        .on_window_event(shell::window_event)
        .run(tauri::generate_context!())
        .expect("could not launch New World");
}
