use crate::{error, load_json, location::MARKER, Paths};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::Path,
    sync::Mutex,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use windows::{core::HSTRING, Win32::Foundation::ERROR_FILE_NOT_FOUND};
use windows_registry::{Type, CURRENT_USER};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVAL: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const LEGACY: &str = r"Software\littleboylinlin\NewWorld";
const NAME: &str = "NewWorldBackground";
const LEGACY_COMMAND: &str = "ElectronBackgroundCommand";
const FLAG: &str = "--background-login";
static SETTINGS: Mutex<()> = Mutex::new(());

fn names() -> (String, String) {
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA") {
        use sha2::{Digest, Sha256};
        let digest = format!("{:x}", Sha256::digest(root.to_string_lossy().as_bytes()));
        let suffix = &digest[..16];
        return (
            format!("{NAME}-{suffix}"),
            format!("{LEGACY_COMMAND}-{suffix}"),
        );
    }
    (NAME.into(), LEGACY_COMMAND.into())
}

fn optional<T>(value: windows_registry::Result<T>) -> Result<Option<T>, String> {
    match value {
        Ok(value) => Ok(Some(value)),
        Err(problem) if problem.code() == ERROR_FILE_NOT_FOUND.to_hresult() => Ok(None),
        Err(problem) => Err(error(problem)),
    }
}

fn configured(name: &str) -> Result<Option<HSTRING>, String> {
    optional(CURRENT_USER.open(RUN).and_then(|key| key.get_hstring(name)))
}

fn application(command: &HSTRING) -> Option<OsString> {
    let command: &[u16] = command;
    let line = command.strip_prefix(&[b'"' as u16])?;
    let end = line.iter().position(|&part| part == b'"' as u16)?;
    let rest = String::from_utf16(&line[end + 1..]).ok()?;
    (rest.trim() == FLAG).then(|| OsString::from_wide(&line[..end]))
}

fn registered_for(command: Option<&HSTRING>, executable: &Path) -> bool {
    command.and_then(application).is_some_and(|path| {
        path.to_string_lossy()
            .eq_ignore_ascii_case(&executable.to_string_lossy())
    })
}

fn command_for(executable: &Path) -> HSTRING {
    let command: Vec<_> = "\""
        .encode_utf16()
        .chain(executable.as_os_str().encode_wide())
        .chain("\" ".encode_utf16())
        .chain(FLAG.encode_utf16())
        .collect();
    HSTRING::from_wide(&command)
}

fn set_command(name: &str, executable: &Path) -> Result<(), String> {
    CURRENT_USER
        .create(RUN)
        .and_then(|key| key.set_hstring(name, &command_for(executable)))
        .map_err(error)
}

pub fn adopt(app: &AppHandle) -> Result<(), String> {
    let _settings = SETTINGS.lock().map_err(error)?;
    let (name, legacy) = names();
    adopt_command(app, &name, &legacy)
}

fn adopt_command(app: &AppHandle, name: &str, legacy: &str) -> Result<(), String> {
    let paths = app.state::<Paths>();
    if !load_json(&paths.native.join(MARKER))["importedSha256"].is_string() {
        return Ok(());
    }
    let Some(command) = configured(name)? else {
        return Ok(());
    };
    let is_electron = application(&command).is_some_and(|path| {
        Path::new(&path)
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("New World.exe"))
    });
    if is_electron {
        CURRENT_USER
            .create(LEGACY)
            .and_then(|key| key.set_hstring(legacy, &command))
            .map_err(error)?;
        set_command(name, &std::env::current_exe().map_err(error)?)?;
    }
    Ok(())
}

pub fn call(window: &WebviewWindow, method: &str, value: &Value) -> Result<Value, String> {
    let _settings = SETTINGS.lock().map_err(error)?;
    let (name, legacy) = names();
    adopt_command(window.app_handle(), &name, &legacy)?;
    let executable = std::env::current_exe().map_err(error)?;
    if method == "setLoginItem" {
        let enabled = value.as_bool().ok_or("Invalid login item")?;
        if enabled {
            set_command(&name, &executable)?;
        } else if registered_for(configured(&name)?.as_ref(), &executable) {
            optional(
                CURRENT_USER
                    .options()
                    .write()
                    .open(RUN)
                    .and_then(|key| key.remove_value(&name)),
            )?;
            optional(
                CURRENT_USER
                    .options()
                    .write()
                    .open(LEGACY)
                    .and_then(|key| key.remove_value(&legacy)),
            )?;
        } else {
            return Ok(json!("off"));
        }
        optional(
            CURRENT_USER
                .options()
                .write()
                .open(APPROVAL)
                .and_then(|key| key.remove_value(&name)),
        )?;
    }
    let approved = optional(
        CURRENT_USER
            .open(APPROVAL)
            .and_then(|key| key.get_value(&name)),
    )?
    .is_none_or(|value| value.ty() != Type::Bytes || matches!(value.first(), None | Some(0 | 2)));
    Ok(json!(
        if approved && registered_for(configured(&name)?.as_ref(), &executable) {
            "on"
        } else {
            "off"
        }
    ))
}
