use crate::{load_json, location::MARKER, Paths};
use std::{
    ffi::OsString,
    fs, io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        process::CommandExt,
    },
    path::Path,
    process::Command,
    sync::Mutex,
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
use windows_registry::{Type, CURRENT_USER};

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
    CURRENT_USER
        .create(r"Software\Classes\.newworld\OpenWithProgids")?
        .set_bytes("New_World Project", Type::Other(0), &[])?;
    // Keep existing Windows Open With choices working under the Electron ProgID.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    Ok(())
}

fn is_ascii_drive(units: &[u16]) -> bool {
    units.len() >= 3
        && u8::try_from(units[0]).is_ok_and(|byte| byte.is_ascii_alphabetic())
        && units[1] == u16::from(b':')
        && units[2] == u16::from(b'\\')
}

fn nsis_dir_arg(dir: &Path) -> Option<OsString> {
    let mut units: Vec<u16> = dir.as_os_str().encode_wide().collect();
    let verbatim_prefix = [
        u16::from(b'\\'),
        u16::from(b'\\'),
        u16::from(b'?'),
        u16::from(b'\\'),
    ];
    if units.starts_with(&verbatim_prefix) && is_ascii_drive(&units[4..]) {
        units.drain(..4);
    }
    while units.last() == Some(&u16::from(b'\\')) && !(units.len() == 3 && is_ascii_drive(&units)) {
        units.pop();
    }
    if units.is_empty()
        || units.iter().any(|&unit| {
            unit == u16::from(b'"')
                || unit == u16::from(b'\r')
                || unit == u16::from(b'\n')
                || unit == 0
        })
    {
        return None;
    }
    let mut arg = Vec::with_capacity(3 + units.len());
    arg.extend_from_slice(&[u16::from(b'_'), u16::from(b'?'), u16::from(b'=')]);
    arg.extend_from_slice(&units);
    Some(OsString::from_wide(&arg))
}

fn remove_uninstaller(path: &Path) -> io::Result<()> {
    for attempt in 0..25 {
        match fs::remove_file(path) {
            Ok(()) => return Ok(()),
            Err(problem) if problem.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(problem) if attempt == 24 => return Err(problem),
            Err(_) => thread::sleep(Duration::from_millis(100)),
        }
    }
    Ok(())
}

pub fn retire_bridge(app: &AppHandle) {
    if !load_json(&app.state::<Paths>().native.join(MARKER))["importedSha256"].is_string() {
        return;
    }
    let app_id = app.config().identifier.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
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
        let Some(parent) = executable.parent() else {
            return;
        };
        let Some(folder) = fs::canonicalize(parent).ok() else {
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
        let Some(dir_arg) = nsis_dir_arg(parent).or_else(|| nsis_dir_arg(Path::new(&location)))
        else {
            return;
        };
        if let Err(problem) =
            crate::platform::handoff_shortcuts(&folder.join("New World.exe"), &executable, &app_id)
        {
            eprintln!("New World could not update the existing shortcuts: {problem}");
            return;
        }
        // Pass `_?=` unquoted and last so NSIS runs synchronously without spawning an async copy.
        match Command::new(&uninstaller)
            .args(["/S", "--updated", "--keep-shortcuts"])
            .raw_arg(&dir_arg)
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .status()
        {
            Ok(status) if status.success() => {
                if let Err(problem) = remove_uninstaller(&uninstaller) {
                    eprintln!("New World could not remove the transition uninstaller: {problem}");
                }
                if let Err(problem) = keep_project_handler(&executable) {
                    eprintln!(
                        "New World could not preserve the previous project handler: {problem}"
                    );
                }
            }
            result => eprintln!("New World could not remove the transition version: {result:?}"),
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_nsis_dir_arg_across_unicode_and_drive_roots() {
        assert_eq!(
            nsis_dir_arg(Path::new(r"C:\Temp\New World 过渡安装")),
            Some(OsString::from(r"_?=C:\Temp\New World 过渡安装"))
        );
        assert_eq!(
            nsis_dir_arg(Path::new(r"\\?\C:\Temp\New World 过渡安装\")),
            Some(OsString::from(r"_?=C:\Temp\New World 过渡安装"))
        );
        assert_eq!(
            nsis_dir_arg(Path::new(r"C:\")),
            Some(OsString::from(r"_?=C:\"))
        );
        assert_eq!(nsis_dir_arg(Path::new("")), None);
        assert_eq!(nsis_dir_arg(Path::new("C:\\Bad\"Dir")), None);
        assert_eq!(nsis_dir_arg(Path::new("C:\\Bad\nDir")), None);
    }

    #[test]
    fn removes_transition_uninstaller_and_ignores_missing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("Uninstall New World.exe");
        fs::write(&file, b"stub").unwrap();
        remove_uninstaller(&file).unwrap();
        assert!(!file.exists());
        remove_uninstaller(&file).unwrap();
    }
}
