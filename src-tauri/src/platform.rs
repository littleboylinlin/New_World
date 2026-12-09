use tauri::{AppHandle, Theme};

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::handoff_shortcuts;

#[cfg(windows)]
pub fn system_theme() -> Theme {
    use windows_registry::CURRENT_USER;

    let dark = CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|key| key.get_u32("AppsUseLightTheme"))
        .ok()
        == Some(0);
    if dark {
        Theme::Dark
    } else {
        Theme::Light
    }
}

#[cfg(target_os = "macos")]
pub fn system_theme() -> Theme {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    use objc2_foundation::{NSArray, NSString};

    let Some(main) = MainThreadMarker::new() else {
        return Theme::Light;
    };
    let dark = NSString::from_str("NSAppearanceNameDarkAqua");
    let names = NSArray::from_slice(&[&*NSString::from_str("NSAppearanceNameAqua"), &*dark]);
    let application = NSApplication::sharedApplication(main);
    if application
        .effectiveAppearance()
        .bestMatchFromAppearancesWithNames(&names)
        .as_deref()
        == Some(dark.as_ref())
    {
        Theme::Dark
    } else {
        Theme::Light
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn system_theme() -> Theme {
    Theme::Light
}

#[cfg(target_os = "macos")]
pub fn menu(app: &AppHandle) -> tauri::Result<()> {
    use crate::language::Languages;
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
    use tauri::Manager;

    let lang = app.state::<Languages>();
    let text = |key| Some(lang.message(key));
    let application = Submenu::with_items(
        app,
        "New World",
        true,
        &[
            &PredefinedMenuItem::about(app, text("macMenu.about").as_deref(), None)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                "open-settings",
                lang.message("settings.title"),
                true,
                Some("CmdOrCtrl+,"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, text("macMenu.hide").as_deref())?,
            &PredefinedMenuItem::hide_others(app, text("macMenu.hideOthers").as_deref())?,
            &PredefinedMenuItem::show_all(app, text("macMenu.showAll").as_deref())?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                "quit",
                lang.message("macMenu.quit"),
                true,
                Some("CmdOrCtrl+Q"),
            )?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        lang.message("main.edit"),
        true,
        &[
            &PredefinedMenuItem::undo(app, text("editor.undo").as_deref())?,
            &PredefinedMenuItem::redo(app, text("editor.redo").as_deref())?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, text("main.cut").as_deref())?,
            &PredefinedMenuItem::copy(app, text("main.copy").as_deref())?,
            &PredefinedMenuItem::paste(app, text("main.paste").as_deref())?,
            &PredefinedMenuItem::select_all(app, text("common.selectAll").as_deref())?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        lang.message("main.view"),
        true,
        &[
            &PredefinedMenuItem::zoom_in(app, text("main.zoomIn").as_deref())?,
            &PredefinedMenuItem::zoom_out(app, text("main.zoomOut").as_deref())?,
            &PredefinedMenuItem::actual_size(app, text("main.resetZoom").as_deref())?,
            &PredefinedMenuItem::fullscreen(app, text("main.fullScreen").as_deref())?,
        ],
    )?;
    app.set_menu(Menu::with_items(app, &[&application, &edit, &view])?)?;
    macos::refresh_dock(app)
}

#[cfg(windows)]
pub fn menu(app: &AppHandle) -> tauri::Result<()> {
    windows::refresh_task(app);
    Ok(())
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn menu(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

#[cfg(target_os = "linux")]
pub fn enable_spellcheck(webview: &tauri::Webview) {
    use webkit2gtk::{WebContextExt, WebViewExt};
    let _ = webview.with_webview(|native| {
        if let Some(context) = native.inner().context() {
            context.set_spell_checking_enabled(true);
        }
    });
}
