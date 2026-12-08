use crate::{backup, load_json, provider, write_json, Paths};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::recover;

pub fn notice(app: &AppHandle) -> Value {
    let paths = app.state::<Paths>();
    let seen = load_json(&paths.app_data.join("NewWorld-tauri-credential-notice.json"));
    json!({
        "model": seen["model"] != true && provider::has_legacy_credentials(&paths),
        "backup": seen["backup"] != true && backup::has_legacy_password(app),
    })
}

pub fn acknowledge(app: &AppHandle) -> Result<Value, String> {
    let paths = app.state::<Paths>();
    let file = paths.app_data.join("NewWorld-tauri-credential-notice.json");
    let seen = load_json(&file);
    let current = notice(app);
    write_json(
        &file,
        &json!({
            "model": seen["model"] == true || current["model"] == true,
            "backup": seen["backup"] == true || current["backup"] == true,
        }),
    )?;
    Ok(Value::Null)
}
