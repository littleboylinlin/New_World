use crate::{error, load_json, write_json, Paths};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::utils::config::Color;
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Emitter, Manager, Theme, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    Window, WindowEvent,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

pub struct Shell {
    settings: PathBuf,
    appearance: PathBuf,
    closing: AtomicBool,
    force_quit: AtomicBool,
    commands: Mutex<Commands>,
}

#[derive(Default)]
struct Commands {
    ready: bool,
    queued: Vec<Value>,
    settings: bool,
}

impl Shell {
    pub fn new(app_data: &Path) -> Self {
        Self {
            settings: app_data.join("NewWorld-settings.json"),
            appearance: app_data.join("NewWorld-appearance.json"),
            closing: AtomicBool::new(false),
            force_quit: AtomicBool::new(false),
            commands: Mutex::new(Commands::default()),
        }
    }

    fn behavior(&self) -> &'static str {
        if load_json(&self.settings)["closeBehavior"] == "background" {
            "background"
        } else {
            "quit"
        }
    }
}

fn platform() -> &'static str {
    match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        platform => platform,
    }
}

fn arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        arch => arch,
    }
}

fn theme(value: &Value) -> Option<Theme> {
    match value.as_str() {
        Some("dark") => Some(Theme::Dark),
        Some("white" | "beige" | "soft-paper") => Some(Theme::Light),
        _ => None,
    }
}

fn background(value: &Value, system: Theme) -> Color {
    match value.as_str() {
        Some("dark") => Color(19, 18, 16, 255),
        Some("beige") => Color(235, 223, 197, 255),
        Some("soft-paper") => Color(238, 233, 226, 255),
        Some("white") => Color(244, 238, 226, 255),
        _ if system == Theme::Dark => Color(19, 18, 16, 255),
        _ => Color(244, 238, 226, 255),
    }
}

type Builder<'a> = WebviewWindowBuilder<'a, tauri::Wry, AppHandle>;

fn builder<'a>(app: &'a AppHandle, label: &str, page: &str) -> Builder<'a> {
    let paths = app.state::<Paths>();
    let shell = app.state::<Shell>();
    let saved = load_json(&shell.appearance);
    let selected = &saved["theme"];
    let selected_theme = theme(selected);
    let dev_url = app.config().build.dev_url.clone();
    let opener = app.clone();
    let info = json!({
        "platform": platform(), "arch": arch(), "label": label,
        "version": app.package_info().version.to_string(),
        "signedUpdates": crate::updates::enabled(app),
        "webPanes": cfg!(any(windows, target_os = "macos")) && label == "main",
        "updatedApp": cfg!(target_os = "macos") && label == "main" && std::env::args().any(|arg| arg == "--confirm-new-world-update"),
        "restoredApp": cfg!(target_os = "macos") && label == "main" && std::env::args().any(|arg| arg == "--new-world-update-restored"),
        "profileReady": paths.ready() && !paths.has_pending_preferences(),
        "language": app.state::<crate::language::Languages>().metadata(),
    });
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
        .title("New World")
        .disable_drag_drop_handler()
        .theme(selected_theme)
        .background_color(background(
            selected,
            selected_theme.unwrap_or_else(crate::platform::system_theme),
        ))
        .data_directory(paths.native.join(crate::location::WEB_DATA))
        .initialization_script(format!(
            "Object.defineProperty(window, '__NEW_WORLD_TAURI__', {{ value: {info} }});"
        ))
        .on_navigation(move |url| {
            let package = matches!(
                (url.scheme(), url.host_str()),
                ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
            );
            let development = cfg!(debug_assertions)
                && !cfg!(feature = "custom-protocol")
                && dev_url
                    .as_ref()
                    .is_some_and(|dev| url.origin() == dev.origin());
            (package || development) && matches!(url.path(), "/" | "/index.html")
        })
        .on_new_window(move |url, _| {
            let github = url.scheme() == "https"
                && url.host_str() == Some("github.com")
                && (url
                    .path()
                    .starts_with("/littleboylinlin/New_World/releases/tag/")
                    || url.path() == "/littleboylinlin/New_World/issues/new");
            let mail = url.scheme() == "mailto" && url.path() == "feedback@writenewworld.com";
            if github || mail {
                let _ = opener.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        });
    #[cfg(all(windows, debug_assertions, feature = "native-smoke"))]
    let builder = if std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA").is_some() {
        match std::env::var("NEW_WORLD_TAURI_CDP_PORT").ok().and_then(|port| port.parse::<u16>().ok()) {
            Some(port) if port > 1024 => builder.additional_browser_args(&format!(
                "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-address=127.0.0.1 --remote-debugging-port={port}"
            )),
            _ => builder,
        }
    } else {
        builder
    };
    builder
}

pub fn build_window(
    app: &AppHandle,
    label: &str,
    page: &str,
    configure: impl for<'a> FnOnce(Builder<'a>) -> Builder<'a> + Send + 'static,
) -> tauri::Result<WebviewWindow> {
    #[cfg(target_os = "macos")]
    {
        let build = move |app: &AppHandle, label: &str, page: &str| {
            let main =
                objc2::MainThreadMarker::new().ok_or(tauri::Error::FailedToReceiveMessage)?;
            let config =
                crate::platform::macos::storage::configuration(&app.state::<Paths>(), main)
                    .map_err(|problem| tauri::Error::Io(std::io::Error::other(problem)))?;
            configure(builder(app, label, page).with_webview_configuration(config)).build()
        };
        if objc2::MainThreadMarker::new().is_some() {
            return build(app, label, page);
        }
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        let app_handle = app.clone();
        let label = label.to_owned();
        let page = page.to_owned();
        app.run_on_main_thread(move || {
            let _ = send.send(build(&app_handle, &label, &page));
        })?;
        receive
            .recv()
            .map_err(|_| tauri::Error::FailedToReceiveMessage)?
    }
    #[cfg(not(target_os = "macos"))]
    configure(builder(app, label, page)).build()
}

pub fn open_reference(window: &WebviewWindow, value: &Value) -> Result<Value, String> {
    let text = value
        .as_str()
        .filter(|text| text.len() <= 8192)
        .ok_or("Invalid reference URL")?;
    let url = Url::parse(text).map_err(error)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Invalid reference URL".into());
    }
    window
        .opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(error)?;
    Ok(Value::Null)
}

pub fn open_main(app: &AppHandle, visible: bool) -> tauri::Result<WebviewWindow> {
    let intro = visible && std::env::var("NEW_WORLD_DISABLE_INTRO").as_deref() != Ok("1");
    let page = if intro {
        "index.html?intro"
    } else {
        "index.html"
    };
    build_window(app, "main", page, move |window| {
        let window = window
            .visible(visible)
            .skip_taskbar(!visible)
            .inner_size(1220.0, 850.0)
            .min_inner_size(480.0, 420.0);
        #[cfg(target_os = "macos")]
        let window = window
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::Position::Logical(tauri::LogicalPosition::new(
                14.0, 16.0,
            )));
        #[cfg(not(target_os = "macos"))]
        let window = window.decorations(false);
        window
    })
}

pub fn show_startup_error(app: &AppHandle, problem: impl std::fmt::Display) {
    eprintln!("New World could not open its library: {problem}");
    let retry_app = app.clone();
    app.dialog()
        .message("无法打开原书库。请检查书库目录和访问权限，或重新接入存储设备，再重试。\n\nCould not open the library. Check its location and permissions, or reconnect the storage device, then retry.")
        .title("New World")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom("重试 / Retry".into(), "退出 / Quit".into()))
        .show(move |retry| {
            if retry {
                retry_app.request_restart();
            } else {
                retry_app.exit(1);
            }
        });
}

pub fn quit(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        app.state::<Shell>()
            .force_quit
            .store(true, Ordering::Release);
        let _ = window.close();
    } else {
        app.exit(0);
    }
}

pub fn settings(app: &AppHandle) {
    show(app);
    let shell = app.state::<Shell>();
    let mut commands = crate::lock(&shell.commands);
    if commands.ready {
        let _ = app.emit_to("main", "new-world:open-settings", ());
    } else {
        commands.settings = true;
    }
}

pub fn show(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_dock_visibility(true);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_skip_taskbar(false);
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn command(app: &AppHandle, value: Value, show_window: bool) {
    if show_window {
        show(app);
    }
    let shell = app.state::<Shell>();
    let mut commands = crate::lock(&shell.commands);
    if commands.ready {
        let _ = app.emit_to("main", "new-world:command", value);
    } else if commands.queued.len() < 64 {
        commands.queued.push(value);
    }
}

pub fn report_ready(window: &WebviewWindow) {
    if window.label() != "main" {
        return;
    }
    let shell = window.state::<Shell>();
    let mut commands = crate::lock(&shell.commands);
    for command in commands.queued.drain(..) {
        let _ = window.emit_to("main", "new-world:command", command);
    }
    commands.ready = true;
    if std::mem::take(&mut commands.settings) {
        let _ = window.emit_to("main", "new-world:open-settings", ());
    }
}

pub fn call(window: &WebviewWindow, method: &str, arg: &Value) -> Result<Value, String> {
    let shell = window.state::<Shell>();
    match method {
        "getCloseBehavior" => return Ok(json!(shell.behavior())),
        "setCloseBehavior" => {
            let mode = arg
                .as_str()
                .filter(|mode| matches!(*mode, "background" | "quit"))
                .ok_or("Invalid close behavior")?;
            write_json(&shell.settings, &json!({ "closeBehavior": mode }))?;
            return Ok(json!(mode));
        }
        "setWindowTheme" => {
            if !matches!(
                arg.as_str(),
                Some("system" | "white" | "dark" | "beige" | "soft-paper")
            ) {
                return Err("Invalid theme".into());
            }
            write_json(&shell.appearance, &json!({ "theme": arg }))?;
            window.set_theme(theme(arg)).map_err(error)?;
            window
                .set_background_color(Some(background(
                    arg,
                    window.theme().unwrap_or(Theme::Light),
                )))
                .map_err(error)?;
        }
        "startDragging" => window.start_dragging().map_err(error)?,
        "minimizeWindow" => window.minimize().map_err(error)?,
        "toggleMaximizeWindow" => {
            if window.is_maximized().map_err(error)? {
                window.unmaximize()
            } else {
                window.maximize()
            }
            .map_err(error)?;
        }
        "closeWindow" => window.close().map_err(error)?,
        "toggleFullScreen" => {
            let full = window.is_fullscreen().map_err(error)?;
            window.set_fullscreen(!full).map_err(error)?;
        }
        "exitFullScreen" => window.set_fullscreen(false).map_err(error)?,
        "isMaximized" => {
            return window
                .is_maximized()
                .map(|value| json!(value))
                .map_err(error)
        }
        "isFullScreen" => {
            return window
                .is_fullscreen()
                .map(|value| json!(value))
                .map_err(error)
        }
        "closeResult" => {
            if shell.closing.swap(false, Ordering::AcqRel) {
                shell.force_quit.store(false, Ordering::Release);
                if arg == true {
                    window.app_handle().exit(0);
                }
            }
        }
        "reloadForLanguage" => {
            crate::provider::clear_owner(window.app_handle(), window.label());
            crate::lock(&shell.commands).ready = false;
            window.reload().map_err(error)?;
        }
        _ => return Err("Invalid window operation".into()),
    }
    Ok(Value::Null)
}

pub fn window_event(window: &Window, event: &WindowEvent) {
    if matches!(event, WindowEvent::Destroyed) {
        window
            .state::<crate::files::Transfers>()
            .clear(window.label());
    }
    if window.label() != "main" {
        return;
    }
    let shell = window.state::<Shell>();
    let Some(view) = window.get_webview_window("main") else {
        return;
    };
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if !crate::lock(&shell.commands).ready {
                // The startup screen has no editor to save. Close the provider window and tray too.
                window.app_handle().exit(0);
                return;
            }
            if !shell.force_quit.load(Ordering::Acquire)
                && shell.behavior() == "background"
                && crate::capture::tray_exists(window.app_handle())
            {
                let _ = window.hide();
                return;
            }
            if !shell.closing.swap(true, Ordering::AcqRel)
                && view
                    .emit_to("main", "new-world:save-before-close", ())
                    .is_err()
            {
                shell.closing.store(false, Ordering::Release);
            }
        }
        WindowEvent::Resized(_) => {
            let _ = view.emit_to(
                "main",
                "new-world:window-maximized",
                window.is_maximized().unwrap_or(false),
            );
            let _ = view.emit_to(
                "main",
                "new-world:window-fullscreen",
                window.is_fullscreen().unwrap_or(false),
            );
        }
        WindowEvent::ThemeChanged(theme) => {
            let value = load_json(&shell.appearance);
            let _ = view.set_background_color(Some(background(&value["theme"], *theme)));
        }
        _ => {}
    }
}
