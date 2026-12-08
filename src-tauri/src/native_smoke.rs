// Compiled only into the debug fixture app used by the macOS installer integration tests.
use crate::{write_json, Paths};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::Path;
use tauri::{Manager, Webview, WebviewWindow};

fn enabled() -> bool {
    std::env::var_os("NEW_WORLD_TAURI_NATIVE_SMOKE").is_some()
        && std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA").is_some()
}

pub fn profile(app_data: &Path) -> Option<[u8; 16]> {
    if !enabled() {
        return None;
    }
    let hash = Sha256::digest(app_data.as_os_str().as_encoded_bytes());
    Some(hash[..16].try_into().unwrap())
}

pub fn run(webview: &Webview) {
    if enabled() && webview.label() == "main" {
        let library =
            include_str!("../../tests/tauri/migration-browser.js").trim_start_matches("export ");
        let print = include_str!("../../tests/tauri/print-probe.js").trim_start_matches("export ");
        let probe = include_str!("../../tests/tauri/native-probe.js");
        let pdf = std::env::var_os("NEW_WORLD_TAURI_PDF_SMOKE").is_some();
        let local_api = std::env::var_os("NEW_WORLD_TAURI_API_SMOKE").is_some();
        let _ = webview.eval(format!(
            "{{ {library}\n {print}\n const testPdf = {pdf};\n const testLocalApi = {local_api};\n {probe}\n }}"
        ));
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
