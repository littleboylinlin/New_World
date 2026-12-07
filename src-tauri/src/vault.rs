use crate::error;
use base64::{engine::general_purpose::STANDARD, Engine};
use uuid::Uuid;

const SERVICE: &str = "com.littleboylinlin.newworld.tauri";
const PREFIX: &str = "new-world-tauri-keyring:";

fn reference(value: &str) -> Option<Uuid> {
    let bytes = STANDARD.decode(value).ok()?;
    let text = std::str::from_utf8(&bytes).ok()?;
    Uuid::parse_str(text.strip_prefix(PREFIX)?).ok()
}

pub(crate) fn is_legacy(value: &str) -> bool {
    !value.is_empty() && reference(value).is_none()
}

fn entry(id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, id).map_err(error)
}

pub fn available() -> bool {
    // A macOS Keychain access can prompt. Probe Linux, where Secret Service may be absent.
    if !cfg!(target_os = "linux") {
        return true;
    }
    entry("availability")
        .is_ok_and(|item| matches!(item.get_password(), Ok(_) | Err(keyring::Error::NoEntry)))
}

pub fn save(value: &str) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    entry(&id)?.set_password(value).map_err(error)?;
    Ok(STANDARD.encode(format!("{PREFIX}{id}")))
}

pub fn read(value: &str) -> Result<String, String> {
    let id = reference(value).ok_or("The saved credential must be entered again in Tauri")?;
    entry(&id.to_string())?.get_password().map_err(error)
}

pub fn remove(value: &str) {
    if let Some(id) = reference(value) {
        if let Ok(item) = entry(&id.to_string()) {
            let _ = item.delete_credential();
        }
    }
}
