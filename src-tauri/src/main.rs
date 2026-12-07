#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup;
mod files;
mod language;
mod profile;
mod project;
mod shell;
mod vault;

use profile::Paths;
use serde_json::Value;
use std::fs;
use std::path::Path;
use tauri::{Manager, WebviewWindow};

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
    if main
        && matches!(
            method.as_str(),
            "legacyStatus" | "legacyBegin" | "legacyRecord" | "legacyBytes" | "legacyFinish"
        )
    {
        return window.state::<Paths>().migration_call(&method, &args);
    }
    if main && method == "closeWindow" {
        return shell::call(&window, &method, arg);
    }
    if !window.state::<Paths>().ready() {
        return Err("The library profile is not ready".into());
    }
    let story = window.label().starts_with("story-");
    match method.as_str() {
        "getBackupState"
        | "setBackupFrequency"
        | "planBackupRetention"
        | "applyBackupRetention"
        | "chooseBackupFolder"
        | "resetBackupFolder"
        | "setBackupPassword"
        | "getBackupPassword"
        | "saveBackup"
        | "finishBackup"
        | "openBackup"
        | "showBackupFolder"
            if main =>
        {
            backup::call(&window, &method, &args)
        }
        "openProject" | "readProject" if main => project::call(&window, &method, &args),
        "saveProject" | "finishProject" if main || story => project::call(&window, &method, &args),
        "fileRead" | "fileWrite" | "fileCancel" if main || story => window
            .state::<files::Transfers>()
            .call(window.label(), &method, &args),
        "getLanguage" => Ok(window.state::<language::Languages>().current()),
        "setLanguage" if main => window.state::<language::Languages>().activate(arg),
        "getStorageLocation" if main => Ok(window.state::<Paths>().storage()),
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
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            project::queue(
                app,
                project::paths(args.iter().skip(1).map(String::as_str), Path::new(&cwd)),
            );
            shell::show(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![desktop_call])
        .setup(|app| {
            let paths = Paths::new()?;
            let languages = language::Languages::new(&paths.app_data)?;
            app.manage(shell::Shell::new(&paths.app_data));
            app.manage(languages);
            app.manage(files::Transfers::default());
            app.manage(backup::Backups::default());
            app.manage(project::Projects::default());
            app.manage(paths);
            shell::open_main(app.handle(), true)?;
            project::queue(
                app.handle(),
                project::paths(
                    std::env::args()
                        .skip(1)
                        .collect::<Vec<_>>()
                        .iter()
                        .map(String::as_str),
                    &std::env::current_dir()?,
                ),
            );
            Ok(())
        })
        .on_window_event(shell::window_event)
        .build(tauri::generate_context!())
        .expect("could not launch New World");
    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        match _event {
            tauri::RunEvent::Opened { urls } => project::queue(
                _app,
                urls.into_iter().filter_map(|url| url.to_file_path().ok()),
            ),
            tauri::RunEvent::Reopen { .. } => shell::show(_app),
            _ => {}
        }
    });
}
