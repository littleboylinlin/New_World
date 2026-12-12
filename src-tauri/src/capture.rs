use crate::{backup, error, language::Languages, load_json, shell, write_json, Paths};
use regex::Regex;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow, Window, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const DEFAULT_SHORTCUT: &str = "Control+Alt+N";
const TRAY: &str = "new-world";
const MODIFIERS: [&str; 5] = ["Control", "Alt", "Shift", "Command", "Super"];
static WORK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^#/(original|reference)/[0-9a-f-]{36}$").expect("valid work hash pattern")
});
static VALID_KEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:[A-Z0-9`=\[\]\\;',./-]|F(?:[1-9]|1[0-9]|2[0-4])|num[0-9]|Space|Tab|Return|Backspace|Escape|Delete|Insert|Home|End|PageUp|PageDown|Left|Right|Up|Down|Plus|PrintScreen|numadd|numsub|nummult|numdiv|numdec)$").expect("valid shortcut key pattern")
});

pub struct Capture {
    file: PathBuf,
    shortcut: Mutex<Binding>,
    recent: Mutex<Vec<(String, String)>>,
    pending: AtomicBool,
}

struct Binding {
    display: String,
    active: Option<Shortcut>,
}

fn normalize(input: &str) -> Option<(String, Option<Shortcut>)> {
    if input == "off" {
        return Some((input.into(), None));
    }
    if input.len() > 48 {
        return None;
    }
    let (mods, key) = input.rsplit_once('+')?;
    let mods = mods.split('+').collect::<Vec<_>>();
    let mut ordered = MODIFIERS
        .iter()
        .copied()
        .filter(|value| mods.contains(value))
        .collect::<Vec<_>>();
    let key = if key.len() == 1 {
        key.to_ascii_uppercase()
    } else {
        key.to_owned()
    };
    if mods.len() != ordered.len()
        || (mods.contains(&"Command") && mods.contains(&"Super"))
        || !VALID_KEY.is_match(&key)
        || (mods == ["Shift"] && (key.len() < 2 || !key.starts_with('F')))
    {
        return None;
    }
    let display = format!("{}+{key}", ordered.join("+"));
    if key == "Plus" && !ordered.contains(&"Shift") {
        ordered.push("Shift");
    }
    let native_mods = ordered
        .into_iter()
        .map(|value| match value {
            "Command" | "Super" => "Super",
            value => value,
        })
        .collect::<Vec<_>>();
    let native_key = match key.as_str() {
        "Return" => "Enter",
        "Plus" | "=" => "Equal",
        "`" => "Backquote",
        "-" => "Minus",
        "[" => "BracketLeft",
        "]" => "BracketRight",
        "\\" => "Backslash",
        ";" => "Semicolon",
        "'" => "Quote",
        "," => "Comma",
        "." => "Period",
        "/" => "Slash",
        "Up" => "ArrowUp",
        "Down" => "ArrowDown",
        "Left" => "ArrowLeft",
        "Right" => "ArrowRight",
        "numadd" => "NumpadAdd",
        "numsub" => "NumpadSubtract",
        "nummult" => "NumpadMultiply",
        "numdiv" => "NumpadDivide",
        "numdec" => "NumpadDecimal",
        other if other.starts_with("num") => {
            return format!("{}+Numpad{}", native_mods.join("+"), &other[3..])
                .parse()
                .ok()
                .map(|shortcut| (display, Some(shortcut)))
        }
        other => other,
    };
    format!("{}+{native_key}", native_mods.join("+"))
        .parse()
        .ok()
        .map(|shortcut| (display, Some(shortcut)))
}

fn label(value: &str) -> String {
    if value == "off" {
        return String::new();
    }
    let mac = cfg!(target_os = "macos");
    value
        .split('+')
        .map(|part| match (mac, part) {
            (true, "Control") => "⌃",
            (true, "Alt") => "⌥",
            (true, "Shift") => "⇧",
            (true, "Command" | "Super") => "⌘",
            (false, "Control") => "Ctrl",
            (false, "Super") if cfg!(target_os = "windows") => "Win",
            (_, part) => part,
        })
        .collect::<Vec<_>>()
        .join(if mac { "" } else { " + " })
}

impl Binding {
    fn state(&self) -> Value {
        json!({ "shortcut": self.display, "defaultShortcut": DEFAULT_SHORTCUT,
            "label": label(&self.display), "registered": self.display == "off" || self.active.is_some() })
    }
}

fn register(app: &AppHandle, shortcut: Shortcut) -> bool {
    !app.global_shortcut().is_registered(shortcut)
        && app
            .global_shortcut()
            .on_shortcut(shortcut, |app, _, event| {
                if event.state() == ShortcutState::Pressed {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = open(&app);
                    });
                }
            })
            .is_ok()
}

impl Capture {
    pub fn new(app: &AppHandle, app_data: &Path) -> Self {
        let file = app_data.join("NewWorld-capture.json");
        let saved = load_json(&file);
        let (display, parsed) = saved["shortcut"]
            .as_str()
            .and_then(normalize)
            .unwrap_or_else(|| normalize(DEFAULT_SHORTCUT).expect("valid default shortcut"));
        let active = parsed.filter(|shortcut| register(app, *shortcut));
        Self {
            file,
            shortcut: Mutex::new(Binding { display, active }),
            recent: Mutex::new(Vec::new()),
            pending: AtomicBool::new(false),
        }
    }
}

pub fn open(app: &AppHandle) -> tauri::Result<()> {
    if !app.state::<Paths>().ready() {
        app.state::<Capture>()
            .pending
            .store(true, Ordering::Release);
        shell::show(app);
        return Ok(());
    }
    let window = if let Some(window) = app.get_webview_window("capture") {
        window
    } else {
        let title = app.state::<Languages>().message("capture.title");
        shell::build_window(app, "capture", "index.html#/capture", move |window| {
            window
                .title(title)
                .visible(false)
                .decorations(false)
                .resizable(false)
                .minimizable(false)
                .maximizable(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .inner_size(520.0, 390.0)
        })?
    };
    if let Ok(cursor) = app.cursor_position() {
        if let Ok(Some(monitor)) = app.monitor_from_point(cursor.x, cursor.y) {
            let area = monitor.work_area();
            let width = window.outer_size()?.width;
            window.set_position(PhysicalPosition::new(
                area.position.x + (area.size.width.saturating_sub(width) / 2) as i32,
                area.position.y + (f64::from(area.size.height) * 0.28).round() as i32,
            ))?;
        }
    }
    window.show()?;
    window.set_focus()?;
    window.emit_to("capture", "new-world:capture-shown", ())
}

pub fn after_ready(app: &AppHandle) {
    if app.state::<Capture>().pending.swap(false, Ordering::AcqRel) {
        // Creating another WebView synchronously from the main-window event loop can deadlock on WebView2.
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = open(&app);
        });
    }
}

pub fn window_event(window: &Window, event: &WindowEvent) {
    if window.label() == "capture" && matches!(event, WindowEvent::Focused(false)) {
        let _ = window.hide();
    }
}

pub fn call(window: &WebviewWindow, method: &str, value: &Value) -> Result<Value, String> {
    let app = window.app_handle();
    let capture = app.state::<Capture>();
    match method {
        "getCaptureState" => return Ok(crate::lock(&capture.shortcut).state()),
        "setCaptureShortcut" => {
            let Some((display, shortcut)) = value.as_str().and_then(normalize) else {
                return Ok(json!({ "ok": false, "error": "invalid" }));
            };
            let mut binding = crate::lock(&capture.shortcut);
            if binding.display == display && binding.active == shortcut {
                return Ok(json!({ "ok": true, "state": binding.state() }));
            }
            if shortcut != binding.active
                && shortcut.is_some_and(|shortcut| !register(app, shortcut))
            {
                return Ok(json!({ "ok": false, "error": "taken" }));
            }
            if let Err(problem) = write_json(&capture.file, &json!({ "shortcut": display })) {
                if shortcut != binding.active {
                    if let Some(shortcut) = shortcut {
                        let _ = app.global_shortcut().unregister(shortcut);
                    }
                }
                return Err(problem);
            }
            if shortcut != binding.active {
                if let Some(shortcut) = binding.active {
                    let _ = app.global_shortcut().unregister(shortcut);
                }
            }
            *binding = Binding {
                display,
                active: shortcut,
            };
            let state = binding.state();
            drop(binding);
            refresh(app).map_err(error)?;
            return Ok(json!({ "ok": true, "state": state }));
        }
        "setRecentWorks" => {
            let next: Vec<(String, String)> = value
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|work| {
                    let title = work["title"].as_str()?;
                    let hash = work["hash"].as_str()?;
                    if title.is_empty() || !WORK.is_match(hash) {
                        return None;
                    }
                    Some((title.chars().take(80).collect(), hash.to_owned()))
                })
                .take(5)
                .collect();
            let mut recent = crate::lock(&capture.recent);
            if *recent == next {
                return Ok(Value::Null);
            }
            *recent = next;
            drop(recent);
            refresh(app).map_err(error)?;
        }
        "hideCapture" => {
            if let Some(capture) = app.get_webview_window("capture") {
                capture.hide().map_err(error)?;
            }
        }
        _ => return Err("Invalid capture request".into()),
    }
    Ok(Value::Null)
}

pub fn tray_exists(app: &AppHandle) -> bool {
    app.tray_by_id(TRAY).is_some()
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let capture = app.state::<Capture>();
    let lang = app.state::<Languages>();
    let state = crate::lock(&capture.shortcut).state();
    let shortcut = state["label"].as_str().unwrap_or_default();
    let mut title = lang.message("capture.title");
    if state["registered"] == true && !shortcut.is_empty() {
        title.push_str(&format!("\t{shortcut}"));
    }

    let menu = Menu::new(app)?;
    let item = |id, title: String| MenuItem::with_id(app, id, title, true, None::<&str>);
    menu.append(&item("tray-capture", title)?)?;
    menu.append(&item("tray-novel", lang.message("writing.create"))?)?;
    let recent = Submenu::new(app, lang.message("tray.recent"), true)?;
    let works = crate::lock(&capture.recent);
    if works.is_empty() {
        recent.append(&MenuItem::new(
            app,
            lang.message("tray.noRecent"),
            false,
            None::<&str>,
        )?)?;
    } else {
        for (title, hash) in works.iter() {
            #[cfg(target_os = "macos")]
            let label = title.as_str();
            #[cfg(not(target_os = "macos"))]
            let label = title.replace('&', "&&");
            recent.append(&MenuItem::with_id(
                app,
                format!("tray-work:{hash}"),
                label,
                true,
                None::<&str>,
            )?)?;
        }
    }
    menu.append(&recent)?;
    menu.append(&item("tray-ideas", lang.message("ideas.title"))?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&item("tray-backup", lang.message("backup.now"))?)?;
    menu.append(&item("tray-folder", lang.message("backup.showFolder"))?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&item(
        "open-settings",
        format!("{}…", lang.message("settings.title")),
    )?)?;
    menu.append(&item("tray-show", lang.message("main.showNewWorld"))?)?;
    menu.append(&item("quit", lang.message("settings.quit"))?)?;
    Ok(menu)
}

pub fn refresh(app: &AppHandle) -> tauri::Result<()> {
    if let Some(tray) = app.tray_by_id(TRAY) {
        tray.set_menu(Some(menu(app)?))?;
    }
    Ok(())
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    TrayIconBuilder::with_id(TRAY)
        .icon(tauri::image::Image::from_bytes(include_bytes!(
            "../../desktop/tray.png"
        ))?)
        .tooltip("New World")
        .menu(&menu(app)?)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                shell::show(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

pub fn menu_event(app: &AppHandle, event: tauri::menu::MenuEvent) {
    let id = event.id().as_ref();
    if let Some(ticket) = id.strip_prefix("selection-idea:") {
        let _ = app.emit_to("main", "new-world:selection-idea", ticket);
        return;
    }
    if let Some((ticket, action)) = id
        .strip_prefix("spelling:")
        .and_then(|id| id.split_once(':'))
    {
        let choice = if action == "learn" {
            json!({ "ticket": ticket })
        } else if let Some(word) = action.strip_prefix("replace:") {
            json!({ "ticket": ticket, "suggestion": word })
        } else {
            return;
        };
        let _ = app.emit_to("main", "new-world:spelling-choice", choice);
        return;
    }
    menu_action(app, id);
}

pub fn append_text_actions(
    window: &WebviewWindow,
    menu: &Menu<tauri::Wry>,
    editable: bool,
) -> tauri::Result<()> {
    let language = window.state::<Languages>();
    if editable {
        menu.append(&PredefinedMenuItem::cut(
            window,
            Some(&language.message("main.cut")),
        )?)?;
    }
    menu.append(&PredefinedMenuItem::copy(
        window,
        Some(&language.message("main.copy")),
    )?)?;
    if editable {
        menu.append_items(&[
            &PredefinedMenuItem::paste(window, Some(&language.message("main.paste")))?,
            &PredefinedMenuItem::select_all(window, Some(&language.message("common.selectAll")))?,
        ])?;
    }
    Ok(())
}

pub fn append_spelling_actions(
    window: &WebviewWindow,
    menu: &Menu<tauri::Wry>,
    ticket: uuid::Uuid,
    suggestions: &[String],
) -> tauri::Result<()> {
    let language = window.state::<Languages>();
    for word in suggestions {
        menu.append(&MenuItem::with_id(
            window,
            format!("spelling:{ticket}:replace:{word}"),
            word,
            true,
            None::<&str>,
        )?)?;
    }
    if suggestions.is_empty() {
        menu.append(&MenuItem::new(
            window,
            language.message("spelling.noSuggestions"),
            false,
            None::<&str>,
        )?)?;
    }
    menu.append_items(&[
        &MenuItem::with_id(
            window,
            format!("spelling:{ticket}:learn"),
            language.message("spelling.addToDictionary"),
            true,
            None::<&str>,
        )?,
        &PredefinedMenuItem::separator(window)?,
    ])
}

pub async fn popup_selection_menu(
    window: &WebviewWindow,
    request: &Value,
) -> Result<Value, String> {
    let ticket = request["ticket"]
        .as_str()
        .and_then(|id| uuid::Uuid::parse_str(id).ok())
        .ok_or("Invalid selection request")?;
    let position = tauri::LogicalPosition::new(
        request["x"].as_f64().ok_or("Invalid menu position")?,
        request["y"].as_f64().ok_or("Invalid menu position")?,
    );
    let editable = request["editable"].as_bool().unwrap_or(false);
    #[cfg(target_os = "macos")]
    let suggestions = match request["spellWord"].as_str().filter(|_| editable) {
        Some(word) => crate::platform::macos::spelling::suggestions(window, word).await?,
        None => None,
    };
    let menu = Menu::new(window).map_err(error)?;
    #[cfg(target_os = "macos")]
    if let Some(suggestions) = suggestions {
        append_spelling_actions(window, &menu, ticket, &suggestions).map_err(error)?;
    }
    append_text_actions(window, &menu, editable).map_err(error)?;
    let language = window.state::<Languages>();
    menu.append_items(&[
        &PredefinedMenuItem::separator(window).map_err(error)?,
        &MenuItem::with_id(
            window,
            format!("selection-idea:{ticket}"),
            language.message("ideas.saveSelection"),
            true,
            None::<&str>,
        )
        .map_err(error)?,
    ])
    .map_err(error)?;
    window.popup_menu_at(&menu, position).map_err(error)?;
    Ok(Value::Null)
}

pub fn menu_action(app: &AppHandle, action: &str) {
    match action {
        "tray-capture" => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = open(&app);
            });
        }
        "tray-novel" => shell::command(app, json!({ "type": "new-novel" }), true),
        "tray-ideas" => shell::command(app, json!({ "type": "ideas" }), true),
        "tray-backup" => shell::command(app, json!({ "type": "backup" }), false),
        "tray-folder" if app.state::<Paths>().ready() => {
            let _ = backup::show_folder(app);
        }
        "open-settings" => shell::settings(app),
        "tray-show" => shell::show(app),
        "quit" => shell::quit(app),
        id if id.starts_with("tray-work:") => shell::command(
            app,
            json!({ "type": "open", "hash": &id["tray-work:".len()..] }),
            true,
        ),
        _ => {}
    }
}
