#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup;
#[cfg(all(target_os = "macos", feature = "macos-benchmark"))]
mod benchmark;
mod capture;
mod files;
mod language;
mod legacy_credentials;
mod local_api;
mod location;
#[cfg(windows)]
mod login;
#[cfg(target_os = "macos")]
#[path = "login/macos.rs"]
mod login;
mod migration;
#[cfg(all(target_os = "macos", debug_assertions, feature = "native-smoke"))]
mod native_smoke;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod pdf;
mod platform;
mod profile;
mod project;
mod provider;
mod secondary;
mod shell;
#[cfg(any(windows, target_os = "linux"))]
mod spelling;
mod updates;
mod vault;
#[cfg(any(windows, target_os = "macos"))]
mod web_pane;

use profile::Paths;
use serde_json::Value;
use std::fs;
use std::path::Path;
use tauri::{Manager, WebviewWindow};
#[cfg(not(any(windows, target_os = "macos")))]
use tauri_plugin_autostart::ManagerExt;

fn load_json(path: &Path) -> Value {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or(Value::Null)
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(value).map_err(error)?;
    bytes.push(b'\n');
    write_atomic(path, &bytes)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let parent = path.parent().ok_or("Invalid file path")?;
    fs::create_dir_all(parent).map_err(error)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(error)?;
    temp.write_all(bytes).map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    temp.persist(path).map_err(error)?;
    Ok(())
}

fn error(problem: impl std::fmt::Display) -> String {
    problem.to_string()
}

fn lock<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[tauri::command]
async fn desktop_call(
    window: WebviewWindow,
    method: String,
    args: Vec<Value>,
) -> Result<Value, String> {
    let arg = args.first().unwrap_or(&Value::Null);
    let main = window.label() == "main";
    #[cfg(all(target_os = "macos", feature = "macos-benchmark"))]
    if main && method == "benchmarkSample" {
        return benchmark::sample(arg);
    }
    if main
        && matches!(
            method.as_str(),
            "legacyStatus"
                | "legacyBegin"
                | "legacyRecord"
                | "legacyBytes"
                | "legacyFinish"
                | "legacyPreferences"
        )
    {
        let app = window.app_handle().clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            app.state::<Paths>().migration_call(&method, &args)
        })
        .await
        .map_err(error)?;
        if matches!(&result, Err(reason) if reason == "pending-location-relaunch") {
            window.app_handle().request_restart();
            return Ok(serde_json::json!({ "status": "relaunch" }));
        }
        return result;
    }
    #[cfg(all(target_os = "macos", debug_assertions, feature = "native-smoke"))]
    if method == "nativeSmokeResult" {
        return native_smoke::result(&window, arg);
    }
    #[cfg(all(target_os = "macos", debug_assertions, feature = "native-smoke"))]
    if method == "nativeSmokeDock" {
        return native_smoke::dock(&window, arg == true).await;
    }
    #[cfg(all(target_os = "macos", debug_assertions, feature = "native-smoke"))]
    if main && method == "nativeSmokeSpelling" {
        return native_smoke::spelling(&window).await;
    }
    #[cfg(all(target_os = "macos", debug_assertions, feature = "native-smoke"))]
    if main && method == "nativeSmokeConfirm" {
        return native_smoke::confirm(&window, arg).await;
    }
    #[cfg(all(target_os = "macos", debug_assertions, feature = "native-smoke"))]
    if main && method == "nativeSmokeDownloadedText" {
        let path = native_smoke::download_path(window.app_handle())
            .ok_or("Native smoke fixture is disabled")?;
        return fs::read_to_string(path).map(Value::String).map_err(error);
    }
    if main && method == "closeWindow" {
        return shell::call(&window, &method, arg);
    }
    if !window.state::<Paths>().ready() {
        return Err("The library profile is not ready".into());
    }
    let story = window.label().starts_with("story-")
        && secondary::active(window.app_handle(), window.label());
    match method.as_str() {
        #[cfg(windows)]
        "legacyRecoverCredentials" if main => {
            let app = window.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || legacy_credentials::recover(&app))
                .await
                .map_err(error)?;
            Ok(Value::Null)
        }
        #[cfg(target_os = "macos")]
        "legacyRecoverCredentials" if main => {
            legacy_credentials::recover(window.app_handle()).await?;
            Ok(Value::Null)
        }
        "legacyCredentialNotice" if main => Ok(legacy_credentials::notice(window.app_handle())),
        "acknowledgeLegacyCredentialNotice" if main => {
            legacy_credentials::acknowledge(window.app_handle())
        }
        "setStorageLocation" | "resetStorageLocation" if main => {
            location::schedule(&window, method == "resetStorageLocation")
        }
        "restartForStorage" if main => {
            window.app_handle().request_restart();
            Ok(Value::Null)
        }
        "providerCall" | "providerStart" | "providerNext" | "providerCancel"
        | "providerRelease"
            if main || story =>
        {
            #[cfg(target_os = "macos")]
            if matches!(method.as_str(), "providerCall" | "providerStart") {
                legacy_credentials::recover(window.app_handle()).await?;
            }
            provider::dispatch(&window, &method, &args).await
        }
        "providerLoad"
        | "providerSave"
        | "providerOpenSecret"
        | "providerSealSecret"
        | "providerRemoveSecret"
            if window.label() == provider::LABEL =>
        {
            provider::storage(&window, &method, arg)
        }
        "openReferenceLink" if main => shell::open_reference(&window, arg),
        "popupSelectionMenu" if main => capture::popup_selection_menu(&window, arg).await,
        #[cfg(target_os = "macos")]
        "learnSpellingWord" if main => {
            platform::macos::spelling::learn(&window, arg.as_str().ok_or("Invalid spelling word")?)
                .await?;
            Ok(Value::Null)
        }
        #[cfg(any(windows, target_os = "linux"))]
        "getSpellingDictionaries"
        | "importSpellingDictionaries"
        | "downloadSpellingDictionary"
        | "removeSpellingDictionary"
        | "checkSpellingWords"
        | "learnSpellingWord"
        | "chooseSpellingSuggestion"
            if main =>
        {
            spelling::call(&window, &method, arg).await
        }
        #[cfg(any(windows, target_os = "macos"))]
        "webPane" if main => web_pane::call(&window, args).await,
        "openReadingWindow" | "openStorySettings" if main => secondary::call(&window, &method, arg),
        "openStoryEditor" | "newStoryWindow" | "reportStoryReady" if story => {
            secondary::call(&window, &method, arg)
        }
        "getCaptureState" | "setCaptureShortcut" | "setRecentWorks" if main => {
            capture::call(&window, &method, arg)
        }
        "hideCapture" | "startDragging" if window.label() == "capture" => {
            if method == "startDragging" {
                shell::call(&window, &method, arg)
            } else {
                capture::call(&window, &method, arg)
            }
        }
        #[cfg(windows)]
        "getLoginItem" | "setLoginItem" if main => login::call(&window, &method, arg),
        #[cfg(target_os = "macos")]
        "getLoginItem" | "setLoginItem" if main => login::call(&window, &method, arg).await,
        #[cfg(not(any(windows, target_os = "macos")))]
        "getLoginItem" | "setLoginItem" if main => {
            let login = window.autolaunch();
            if method == "setLoginItem" {
                if arg.as_bool().ok_or("Invalid login item")? {
                    login.enable()
                } else {
                    login.disable()
                }
                .map_err(error)?;
            }
            Ok(serde_json::json!(if login.is_enabled().map_err(error)? {
                "on"
            } else {
                "off"
            }))
        }
        "getBackupState"
        | "setBackupFrequency"
        | "planBackupRetention"
        | "applyBackupRetention"
        | "chooseBackupFolder"
        | "resetBackupFolder"
        | "setBackupPassword"
        | "getBackupPassword"
        | "saveBackup"
        | "finishBackup"
        | "openBackup"
        | "showBackupFolder"
            if main =>
        {
            #[cfg(target_os = "macos")]
            if method == "getBackupPassword" {
                legacy_credentials::recover(window.app_handle()).await?;
            }
            backup::call(&window, &method, &args)
        }
        "openProject" | "readProject" if main => project::call(&window, &method, &args),
        "saveProject" | "finishProject" if main || story => project::call(&window, &method, &args),
        "saveDownload" | "finishDownload" if main || story => {
            files::download(&window, &method, &args)
        }
        "fileRead" | "fileWrite" | "fileCancel" if main || story => window
            .state::<files::Transfers>()
            .call(window.label(), &method, &args),
        "getLanguage" => Ok(window.state::<language::Languages>().current()),
        "setLanguage" if main => {
            let pack = window.state::<language::Languages>().activate(arg)?;
            platform::menu(window.app_handle()).map_err(error)?;
            capture::refresh(window.app_handle()).map_err(error)?;
            Ok(pack)
        }
        "checkSignedUpdate" | "downloadSignedUpdate" | "installSignedUpdate" if main => {
            updates::call(&window, &method, arg).await
        }
        "getAiState" | "setAiEnabled" | "setAiPort" | "createAiClient" | "updateAiClient"
        | "rotateAiToken" | "deleteAiClient" | "listAiAudit" | "clearAiAudit"
        | "aiDispatchResult" | "aiConfirmDecision"
            if main =>
        {
            local_api::LocalApi::call(&window, &method, &args).await
        }
        #[cfg(any(windows, target_os = "macos", target_os = "linux"))]
        "savePdf" if main => pdf::save(&window, &args).await,
        #[cfg(target_os = "macos")]
        "taskReminderPermission" | "requestTaskReminderPermission" | "showTaskReminder" if main => {
            platform::macos::reminders::call(&window, &method, arg).await
        }
        "getStorageLocation" if main => Ok(window.state::<Paths>().storage()),
        "reportReady" => {
            shell::report_ready(&window);
            if main {
                #[cfg(windows)]
                if let Err(problem) = login::adopt(window.app_handle()) {
                    eprintln!("New World startup setting: {problem}");
                }
                #[cfg(windows)]
                updates::windows::retire_bridge(window.app_handle());
                #[cfg(target_os = "macos")]
                if let Err(problem) = login::adopt(&window).await {
                    eprintln!("New World startup setting: {problem}");
                }
                capture::after_ready(window.app_handle());
                local_api::LocalApi::ready(&window).await;
            }
            Ok(Value::Null)
        }
        #[cfg(target_os = "macos")]
        "confirmUpdatedAppReady" if main => {
            updates::macos::confirm_ready()?;
            Ok(Value::Null)
        }
        "getCloseBehavior"
        | "startDragging"
        | "setCloseBehavior"
        | "setWindowTheme"
        | "minimizeWindow"
        | "toggleMaximizeWindow"
        | "toggleFullScreen"
        | "isMaximized"
        | "isFullScreen"
        | "exitFullScreen"
        | "closeResult"
        | "reloadForLanguage"
            if main =>
        {
            shell::call(&window, &method, arg)
        }
        _ => Err("Desktop operation is unavailable for this window".into()),
    }
}

fn main() {
    #[cfg(all(target_os = "macos", feature = "macos-benchmark"))]
    benchmark::phase("mainEntered");
    #[cfg(target_os = "macos")]
    if let Some(result) = updates::macos::worker() {
        if let Err(problem) = result {
            eprintln!("New World update: {problem}");
            std::process::exit(1);
        }
        return;
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if app.get_webview_window("main").is_none()
                || args.iter().any(|arg| arg == "--background-login")
            {
                return;
            }
            project::queue(
                app,
                project::paths(args.iter().skip(1).map(String::as_str), Path::new(&cwd)),
            );
            if args.iter().any(|arg| arg == "--quick-note") {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = capture::open(&app);
                });
            } else {
                shell::show(app);
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build());
    #[cfg(not(any(windows, target_os = "macos")))]
    let builder = builder.plugin(
        tauri_plugin_autostart::Builder::new()
            .args(["--background-login"])
            .build(),
    );
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            desktop_call,
            provider::provider_connect,
            provider::provider_result
        ])
        .setup(|app| {
            #[cfg(all(target_os = "macos", feature = "macos-benchmark"))]
            benchmark::phase("applicationReady");
            if updates::enabled(app.handle()) {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            let paths = match Paths::new() {
                Ok(paths) => paths,
                Err(problem) => {
                    shell::show_startup_error(app.handle(), problem);
                    return Ok(());
                }
            };
            let languages = language::Languages::new(&paths.app_data)?;
            languages.cleanup();
            app.manage(shell::Shell::new(&paths.app_data));
            app.manage(languages);
            app.manage(files::Transfers::default());
            app.manage(backup::Backups::default());
            app.manage(project::Projects::default());
            app.manage(secondary::Secondary::default());
            app.manage(updates::Updates::default());
            app.manage(provider::Provider::default());
            #[cfg(target_os = "macos")]
            app.manage(legacy_credentials::Recovery::default());
            #[cfg(any(windows, target_os = "linux"))]
            app.manage(spelling::Spelling::default());
            app.manage(capture::Capture::new(app.handle(), &paths.app_data));
            app.manage(local_api::LocalApi::new(app.handle(), &paths.app_data));
            let updated_restart = cfg!(windows) && updates::consume_restarted(&paths.app_data);
            app.manage(paths);
            #[cfg(target_os = "macos")]
            platform::macos::reminders::setup(app.handle());
            platform::menu(app.handle())?;
            if let Err(problem) = capture::setup_tray(app.handle()) {
                eprintln!("Tray unavailable: {problem}");
            }
            let at_login =
                !updated_restart && std::env::args().any(|arg| arg == "--background-login");
            #[cfg(target_os = "macos")]
            let at_login = at_login || login::opened_at_login();
            let background =
                capture::tray_exists(app.handle()) && app.state::<Paths>().ready() && at_login;
            #[cfg(target_os = "macos")]
            if background {
                app.set_dock_visibility(false);
            }
            #[cfg(all(target_os = "macos", feature = "macos-benchmark"))]
            benchmark::phase("windowRequested");
            if let Err(problem) = shell::open_main(app.handle(), !background) {
                shell::show_startup_error(app.handle(), problem);
                return Ok(());
            }
            #[cfg(all(target_os = "macos", feature = "macos-benchmark"))]
            benchmark::phase("windowCreated");
            if !updated_restart && std::env::args().any(|arg| arg == "--quick-note") {
                let app = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = capture::open(&app);
                });
            }
            if !updated_restart {
                project::queue(
                    app.handle(),
                    project::paths(
                        std::env::args()
                            .skip(1)
                            .collect::<Vec<_>>()
                            .iter()
                            .map(String::as_str),
                        &std::env::current_dir()?,
                    ),
                );
            }
            Ok(())
        })
        .on_menu_event(capture::menu_event)
        .on_permission_request(|webview, kind| {
            use tauri::webview::{PermissionKind, PermissionResponse};
            if webview.label() == "main" && matches!(kind, PermissionKind::Notifications) {
                PermissionResponse::Default
            } else {
                PermissionResponse::Deny
            }
        })
        .on_page_load(|_webview, _payload| {
            if _webview.label() == "main"
                && _payload.event() == tauri::webview::PageLoadEvent::Started
            {
                local_api::LocalApi::reset(_webview.app_handle());
                #[cfg(any(windows, target_os = "macos"))]
                web_pane::close_all();
            }
            #[cfg(all(target_os = "macos", debug_assertions, feature = "native-smoke"))]
            if _payload.event() == tauri::webview::PageLoadEvent::Finished {
                native_smoke::run(_webview);
            }
            #[cfg(all(target_os = "macos", feature = "macos-benchmark"))]
            if _payload.event() == tauri::webview::PageLoadEvent::Finished {
                benchmark::run(_webview);
            }
            #[cfg(target_os = "linux")]
            if _payload.event() == tauri::webview::PageLoadEvent::Finished
                && _webview.label() != provider::LABEL
            {
                platform::enable_spellcheck(_webview);
            }
        })
        .on_window_event(|window, event| {
            shell::window_event(window, event);
            capture::window_event(window, event);
            secondary::window_event(window, event);
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if window.label() == "main" {
                    local_api::LocalApi::reset(window.app_handle());
                    #[cfg(any(windows, target_os = "macos"))]
                    web_pane::close_all();
                }
                provider::clear_owner(window.app_handle(), window.label());
            }
        })
        .build(tauri::generate_context!())
        .expect("could not launch New World");
    app.run(|_app, _event| {
        #[cfg(any(windows, target_os = "macos"))]
        if matches!(&_event, tauri::RunEvent::Exit) {
            web_pane::close_all();
        }
        #[cfg(target_os = "macos")]
        match _event {
            tauri::RunEvent::Opened { urls } => project::queue(
                _app,
                urls.into_iter().filter_map(|url| url.to_file_path().ok()),
            ),
            tauri::RunEvent::Reopen { .. } => shell::show(_app),
            _ => {}
        }
    });
}
