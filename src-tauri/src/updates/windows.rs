use crate::{load_json, location::MARKER, Paths};
use std::{fs, os::windows::process::CommandExt, path::Path, process::Command, sync::Mutex};
use tauri::{AppHandle, Manager};
use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
use windows_registry::CURRENT_USER;

const BRIDGE: &str = r"Software\4863683c-0789-584a-8114-d6f83946fadf";
const PROJECT: &str = r"Software\Classes\New_World Project";
static RETIREMENT: Mutex<()> = Mutex::new(());

fn keep_project_handler(executable: &Path) -> windows_registry::Result<()> {
    let command = format!(r#""{}" "%1""#, executable.display());
    let icon = format!(r#""{}",0"#, executable.display());
    CURRENT_USER
        .create(format!(r"{PROJECT}\shell\open\command"))?
        .set_string("", &command)?;
    CURRENT_USER
        .create(format!(r"{PROJECT}\DefaultIcon"))?
        .set_string("", &icon)?;
    CURRENT_USER
        .create(PROJECT)?
        .set_string("", "New_World novel project")?;
    // Keep existing Windows Open With choices working under the Electron ProgID.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    Ok(())
}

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
            Ok(status) if status.success() => {
                if let Err(problem) = keep_project_handler(&executable) {
                    eprintln!(
                        "New World could not preserve the previous project handler: {problem}"
                    );
                }
            }
            result => eprintln!("New World could not remove the transition version: {result:?}"),
        }
    });
}
