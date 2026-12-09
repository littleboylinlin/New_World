use crate::{load_json, location::MARKER, Paths};
use std::{fs, os::windows::process::CommandExt, path::Path, process::Command, sync::Mutex};
use tauri::{AppHandle, Manager};
use windows_registry::CURRENT_USER;

const BRIDGE: &str = r"Software\4863683c-0789-584a-8114-d6f83946fadf";
static RETIREMENT: Mutex<()> = Mutex::new(());

pub fn retire_bridge(app: &AppHandle) {
    if !load_json(&app.state::<Paths>().native.join(MARKER))["importedSha256"].is_string() {
        return;
    }
    let app_id = app.config().identifier.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let Ok(_guard) = RETIREMENT.lock() else {
            return;
        };
        let Ok(registration) = CURRENT_USER.open(BRIDGE) else {
            return;
        };
        if registration.get_u32("TauriHandoff").ok() != Some(1) {
            return;
        }
        let Ok(location) = registration.get_string("InstallLocation") else {
            return;
        };
        let Ok(executable) = std::env::current_exe() else {
            return;
        };
        let Some(folder) = executable
            .parent()
            .and_then(|path| fs::canonicalize(path).ok())
        else {
            return;
        };
        if fs::canonicalize(Path::new(&location)).ok().as_ref() != Some(&folder)
            || !folder.join("New World.exe").is_file()
        {
            return;
        }
        let uninstaller = folder.join("Uninstall New World.exe");
        if !fs::symlink_metadata(&uninstaller).is_ok_and(|metadata| metadata.is_file()) {
            return;
        }
        if let Err(problem) =
            crate::platform::handoff_shortcuts(&folder.join("New World.exe"), &executable, &app_id)
        {
            eprintln!("New World could not update the existing shortcuts: {problem}");
            return;
        }
        match Command::new(uninstaller)
            .args(["/S", "--updated", "--keep-shortcuts"])
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .status()
        {
            Ok(status) if status.success() => {}
            result => eprintln!("New World could not remove the transition version: {result:?}"),
        }
    });
}
