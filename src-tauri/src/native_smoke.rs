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
        let reminders = std::env::var_os("NEW_WORLD_TAURI_REMINDERS_SMOKE").is_some();
        let test_project = std::env::var_os("NEW_WORLD_TAURI_PROJECT_SMOKE").is_some();
        let parity_mode = std::env::var("NEW_WORLD_TAURI_PARITY_SMOKE")
            .ok()
            .map(Value::String)
            .unwrap_or(Value::Null);
        let keep_open = std::env::var_os("NEW_WORLD_TAURI_NATIVE_SMOKE")
            .is_some_and(|mode| mode == "keep-open");
        let web_site = std::env::var("NEW_WORLD_TAURI_WEB_SMOKE_SITE")
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .unwrap_or(Value::Null);
        let credential_profile = std::env::var("NEW_WORLD_TAURI_CREDENTIALS_SMOKE")
            .ok()
            .map(Value::String)
            .unwrap_or(Value::Null);
        let _ = webview.eval(format!(
            "{{ {library}\n {print}\n {web_panes}\n {project}\n const testPdf = {pdf};\n const testLocalApi = {local_api};\n const testDock = {dock};\n const testSpelling = {spelling};\n const testReminders = {reminders};\n const testProject = {test_project};\n const testParity = {parity_mode};\n const testCredentialProfile = {credential_profile};\n const keepOpen = {keep_open};\n const webSite = {web_site};\n {probe}\n }}"
        ));
    }
}

pub fn seed_transfer_key(
    paths: &Paths,
    keychain: &security_framework::os::macos::keychain::SecKeychain,
    service: &str,
    id: uuid::Uuid,
) -> Result<(), String> {
    use crate::{error, load_json};
    use std::{
        fs,
        io::Read,
        thread,
        time::{Duration, Instant},
    };
    use zeroize::Zeroizing;

    if !enabled() || std::env::var_os("NEW_WORLD_TAURI_CREDENTIALS_SMOKE").is_none() {
        return Ok(());
    }
    let fixture = paths.app_data.join("native-smoke-transfer-key");
    let mut file = match fs::File::open(&fixture) {
        Ok(file) => file,
        Err(problem) if problem.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(problem) => return Err(error(problem)),
    };
    let mut key = Zeroizing::new([0u8; 32]);
    file.read_exact(key.as_mut()).map_err(error)?;
    drop(file);
    fs::remove_file(fixture).map_err(error)?;

    // Wait for the installed WebView to render the library while Keychain access is pending.
    let output = paths.app_data.join("native-smoke.json");
    let deadline = Instant::now() + Duration::from_secs(15);
    while load_json(&output)["credentialHome"] != true {
        if Instant::now() >= deadline {
            return Err("The library did not open while Keychain access was pending".into());
        }
        thread::sleep(Duration::from_millis(50));
    }
    keychain
        .add_generic_password(service, &id.to_string(), key.as_ref())
        .map_err(error)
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

pub async fn confirm(window: &WebviewWindow, point: &Value) -> Result<Value, String> {
    use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType, NSWindow};
    use objc2_foundation::NSPoint;
    use objc2_web_kit::WKWebView;

    if !enabled() || std::env::var_os("NEW_WORLD_TAURI_API_SMOKE").is_none() {
        return Err("Native smoke fixture is disabled".into());
    }
    let x = point["x"].as_f64().ok_or("Invalid AppKit click position")?;
    let y = point["y"].as_f64().ok_or("Invalid AppKit click position")?;
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |native| {
            let click = || -> Result<Value, String> {
                // The current window and its WebView are owned by this AppKit thread.
                let view = unsafe { native.inner().cast::<WKWebView>().as_ref() }
                    .ok_or("WKWebView is unavailable")?;
                let window = unsafe { native.ns_window().cast::<NSWindow>().as_ref() }
                    .ok_or("AppKit window is unavailable")?;
                let bounds = view.bounds();
                if !(0.0..bounds.size.width).contains(&x) || !(0.0..bounds.size.height).contains(&y) {
                    return Err("The click is outside the WebView".into());
                }
                let height = if view.isFlipped() { y } else { bounds.size.height - y };
                let point = view.convertPoint_toView(NSPoint::new(x, height), None);
                window.makeKeyAndOrderFront(None);
                for event_type in [NSEventType::LeftMouseDown, NSEventType::LeftMouseUp] {
                    let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                        event_type, point, NSEventModifierFlags::empty(), 0.0, window.windowNumber(), None, 0, 1, 1.0,
                    ).ok_or("Could not create an AppKit mouse event")?;
                    window.sendEvent(&event);
                }
                Ok(Value::Null)
            };
            let _ = send.send(click());
        })
        .map_err(crate::error)?;
    receive.await.map_err(crate::error)?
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
