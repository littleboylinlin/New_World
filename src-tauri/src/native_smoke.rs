// Compiled only into the debug fixture app used by the macOS installer integration tests.
use crate::{write_json, Paths};
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Webview, WebviewWindow};

fn enabled() -> bool {
    std::env::var_os("NEW_WORLD_TAURI_NATIVE_SMOKE").is_some()
        && std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA").is_some()
}

pub fn run(webview: &Webview) {
    if enabled() && webview.label() == "main" {
        let library =
            include_str!("../../tests/tauri/migration-browser.js").trim_start_matches("export ");
        let print = include_str!("../../tests/tauri/print-probe.js").trim_start_matches("export ");
        let probe = include_str!("../../tests/tauri/native-probe.js");
        let web_panes = include_str!("../../tests/tauri/web-panes-probe.js");
        let project = include_str!("../../tests/tauri/project-probe.js");
        let pdf = std::env::var_os("NEW_WORLD_TAURI_PDF_SMOKE").is_some();
        let local_api = std::env::var_os("NEW_WORLD_TAURI_API_SMOKE").is_some();
        let dock = std::env::var_os("NEW_WORLD_TAURI_DOCK_SMOKE").is_some();
        let spelling = std::env::var_os("NEW_WORLD_TAURI_SPELLING_SMOKE").is_some();
        let test_project = std::env::var_os("NEW_WORLD_TAURI_PROJECT_SMOKE").is_some();
        let keep_open = std::env::var_os("NEW_WORLD_TAURI_NATIVE_SMOKE")
            .is_some_and(|mode| mode == "keep-open");
        let web_site = std::env::var("NEW_WORLD_TAURI_WEB_SMOKE_SITE")
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .unwrap_or(Value::Null);
        let _ = webview.eval(format!(
            "{{ {library}\n {print}\n {web_panes}\n {project}\n const testPdf = {pdf};\n const testLocalApi = {local_api};\n const testDock = {dock};\n const testSpelling = {spelling};\n const testProject = {test_project};\n const keepOpen = {keep_open};\n const webSite = {web_site};\n {probe}\n }}"
        ));
    }
}

pub async fn spelling(window: &WebviewWindow) -> Result<Value, String> {
    use crate::platform::macos::spelling::suggestions;

    if !enabled() || std::env::var_os("NEW_WORLD_TAURI_SPELLING_SMOKE").is_none() {
        return Err("Native smoke fixture is disabled".into());
    }
    Ok(serde_json::json!({
        "misspelled": suggestions(window, "recieve").await?,
        "recognized": suggestions(window, "receive").await?.is_none(),
    }))
}

pub async fn dock(window: &WebviewWindow, activate: bool) -> Result<Value, String> {
    use objc2::{runtime::NSObjectProtocol, sel, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSApplicationDelegate};
    use serde_json::json;

    if !enabled() || window.label() != "main" {
        return Err("Native smoke fixture is disabled".into());
    }
    let app = window.app_handle().clone();
    let (send, received) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let read = || -> Result<Value, String> {
                let main = MainThreadMarker::new().ok_or("AppKit main thread is unavailable")?;
                let application = NSApplication::sharedApplication(main);
                let delegate = application
                    .delegate()
                    .ok_or("No AppKit application delegate")?;
                if !delegate.respondsToSelector(sel!(applicationDockMenu:)) {
                    return Err("The native Dock menu callback is missing".into());
                }
                let menu = delegate
                    .applicationDockMenu(&application)
                    .ok_or("No native Dock menu")?;
                let titles: Vec<_> = (0..menu.numberOfItems())
                    .filter_map(|index| {
                        menu.itemAtIndex(index).map(|item| item.title().to_string())
                    })
                    .collect();
                if activate && !titles.is_empty() {
                    menu.performActionForItemAtIndex(0);
                }
                let capture = app
                    .get_webview_window("capture")
                    .is_some_and(|window| window.is_visible().unwrap_or(false));
                Ok(json!({ "titles": titles, "capture": capture }))
            };
            let _ = send.send(read());
        })
        .map_err(crate::error)?;
    received.await.map_err(crate::error)?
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

pub fn download_path(app: &AppHandle) -> Option<PathBuf> {
    if enabled() && std::env::var_os("NEW_WORLD_TAURI_WEB_SMOKE_SITE").is_some() {
        Some(app.state::<Paths>().app_data.join("pane-download.txt"))
    } else {
        None
    }
}
