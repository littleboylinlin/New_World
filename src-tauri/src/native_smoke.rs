// Compiled only into the debug fixture app used by the macOS integration test.
use crate::{write_json, Paths};
use serde_json::Value;
use tauri::{Manager, Webview, WebviewWindow};

fn enabled() -> bool {
    std::env::var_os("NEW_WORLD_TAURI_NATIVE_SMOKE").is_some()
        && std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA").is_some()
}

pub fn run(webview: &Webview) {
    if enabled() && webview.label() == "main" {
        let _ = webview.eval(include_str!("../../tests/tauri/wkwebview-probe.js"));
    }
}

pub fn result(window: &WebviewWindow, value: &Value) -> Result<Value, String> {
    if !enabled() || window.label() != "main" {
        return Err("Native smoke fixture is disabled".into());
    }
    write_json(
        &window.state::<Paths>().app_data.join("native-smoke.json"),
        value,
    )?;
    Ok(Value::Null)
}
