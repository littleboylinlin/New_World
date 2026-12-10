use super::{
    choose_download, menu_action, web_url, DownloadReplacement, Failure, MenuAction, PaneState,
    Reply,
};
use crate::{error, language::Languages};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    ffi::c_void,
    path::{Path, PathBuf},
    rc::Rc,
};
use tauri::{Manager, WebviewWindow};
use tempfile::TempDir;
use webview2_com::{
    take_pwstr, CapturePreviewCompletedHandler, ContextMenuRequestedEventHandler,
    CustomItemSelectedEventHandler, DocumentTitleChangedEventHandler, DownloadStartingEventHandler,
    ExecuteScriptCompletedHandler, FocusChangedEventHandler, HistoryChangedEventHandler,
    LaunchingExternalUriSchemeEventHandler, Microsoft::Web::WebView2::Win32::*,
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    ServerCertificateErrorDetectedEventHandler, SourceChangedEventHandler,
    StateChangedEventHandler,
};
use windows::{
    core::{Interface, BOOL, HSTRING, PWSTR},
    Win32::{
        System::Com::{IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET},
        UI::Shell::SHCreateMemStream,
    },
};
use wry::{WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

pub(super) struct NativePane {
    pub view: WebView,
    _profile: TempDir,
}

impl NativePane {
    pub(super) fn new(window: &WebviewWindow, state: Rc<PaneState>) -> Result<Self, String> {
        let profile = tempfile::Builder::new()
            .prefix("new-world-private-web-")
            .tempdir()
            .map_err(error)?;
        let mut context = WebContext::new(Some(profile.path().to_path_buf()));
        let view = super::configure(WebViewBuilder::new_with_web_context(&mut context), &state)
            .with_browser_accelerator_keys(false)
            .with_additional_browser_args(concat!(
                "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,WebBluetooth,WebUSB,WebHID,",
                "WebSerial,WebMidi,FileSystemAccessAPI,WebOTP --disable-breakpad"
            ))
            .build_as_child(window).map_err(error)?;
        let pane = Self {
            view,
            _profile: profile,
        };
        unsafe { pane.attach(state) }.map_err(error)?;
        Ok(pane)
    }

    unsafe fn attach(&self, state: Rc<PaneState>) -> windows::core::Result<()> {
        let webview = self.view.webview();
        let mut in_private = BOOL::default();
        webview
            .cast::<ICoreWebView2_13>()?
            .Profile()?
            .IsInPrivateModeEnabled(&mut in_private)?;
        if !in_private.as_bool() {
            return Err(windows::core::Error::new(
                windows::Win32::Foundation::E_ACCESSDENIED,
                "WebView2 did not create a private profile",
            ));
        }
        let settings = webview.Settings()?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsWebMessageEnabled(false)?;
        self.view
            .controller()
            .cast::<ICoreWebView2Controller4>()?
            .SetAllowExternalDrop(false)?;

        let mut token = 0;
        webview.add_FrameNavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    let url = string(|out| args.Uri(out))?;
                    args.SetCancel(
                        web_url(&url).is_none()
                            && !matches!(url.as_str(), "about:blank" | "about:srcdoc"),
                    )?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        webview
            .cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                    if let Some(args) = args {
                        args.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        let certificate = state.clone();
        webview
            .cast::<ICoreWebView2_14>()?
            .add_ServerCertificateErrorDetected(
                &ServerCertificateErrorDetectedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        args.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL)?;
                        let url = string(|out| args.RequestUri(out))?;
                        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                        args.ErrorStatus(&mut status)?;
                        let mut page = certificate.page.borrow_mut();
                        if web_url(&url) == web_url(&page.url) && web_url(&url).is_some() {
                            page.error = Some(Failure {
                                kind: "certificate",
                                code: status.0,
                                description: format!("WebView2 ({})", status.0),
                                url,
                            });
                            page.loading = false;
                            drop(page);
                            certificate.report(None);
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )?;

        navigation(&webview, &state)?;
        let focus = state.clone();
        self.view.controller().add_GotFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                focus.focus();
                Ok(())
            })),
            &mut token,
        )?;
        let environment = self
            .view
            .environment()
            .cast::<ICoreWebView2Environment9>()?;
        let menu = state.clone();
        webview
            .cast::<ICoreWebView2_11>()?
            .add_ContextMenuRequested(
                &ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        if let Err(problem) = context_menu(&environment, &menu, &args) {
                            args.SetHandled(true)?;
                            return Err(problem);
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        webview.cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    download(&state, args)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        Ok(())
    }

    pub(super) fn control(&self, action: &str) -> Result<(), String> {
        let view = self.view.webview();
        unsafe {
            match action {
                "back" => {
                    if history(&view, true)? {
                        view.GoBack().map_err(error)
                    } else {
                        Ok(())
                    }
                }
                "forward" => {
                    if history(&view, false)? {
                        view.GoForward().map_err(error)
                    } else {
                        Ok(())
                    }
                }
                "reload" => view.Reload().map_err(error),
                "stop" => view.Stop().map_err(error),
                _ => Err("Invalid browser control".into()),
            }
        }
    }

    pub(super) fn evaluate(
        &self,
        script: &str,
        callback: impl FnOnce(String) + 'static,
    ) -> Result<(), String> {
        let handler = ExecuteScriptCompletedHandler::create(Box::new(move |status, json| {
            callback(if status.is_ok() { json } else { String::new() });
            Ok(())
        }));
        unsafe {
            self.view
                .webview()
                .ExecuteScript(&HSTRING::from(script), &handler)
        }
        .map_err(error)
    }

    pub(super) fn capture(&self, reply: Reply) {
        let Some(stream) = (unsafe { SHCreateMemStream(None) }) else {
            return reply(Err("Could not create a WebView2 snapshot stream".into()));
        };
        let finished = Rc::new(RefCell::new(Some(reply)));
        let send = finished.clone();
        let captured = stream.clone();
        let handler = CapturePreviewCompletedHandler::create(Box::new(move |status| {
            let result = status
                .map_err(error)
                .and_then(|_| unsafe { png(&captured) });
            if let Some(reply) = send.borrow_mut().take() {
                reply(result.map(|png| json!(png)));
            }
            Ok(())
        }));
        if let Err(problem) = unsafe {
            self.view.webview().CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &handler,
            )
        } {
            if let Some(reply) = finished.borrow_mut().take() {
                reply(Err(error(problem)));
            }
        }
    }
}

fn string(
    get: impl FnOnce(&mut PWSTR) -> windows::core::Result<()>,
) -> windows::core::Result<String> {
    let mut text = PWSTR::null();
    get(&mut text)?;
    Ok(take_pwstr(text))
}

unsafe fn history(view: &ICoreWebView2, back: bool) -> Result<bool, String> {
    let mut value = BOOL::default();
    if back {
        view.CanGoBack(&mut value)
    } else {
        view.CanGoForward(&mut value)
    }
    .map_err(error)?;
    Ok(value.as_bool())
}

unsafe fn refresh(view: &ICoreWebView2, state: &PaneState) -> windows::core::Result<()> {
    let mut go_back = BOOL::default();
    let mut go_forward = BOOL::default();
    view.CanGoBack(&mut go_back)?;
    view.CanGoForward(&mut go_forward)?;
    let source = string(|out| view.Source(out))?;
    let title = string(|out| view.DocumentTitle(out))?;
    let mut page = state.page.borrow_mut();
    page.can_go_back = go_back.as_bool();
    page.can_go_forward = go_forward.as_bool();
    if page.error.is_none() && !page.loading && web_url(&source).is_some() {
        page.url = source;
        page.title = title;
    }
    drop(page);
    state.report(None);
    Ok(())
}

unsafe fn navigation(view: &ICoreWebView2, state: &Rc<PaneState>) -> windows::core::Result<()> {
    let mut token = 0;
    let navigation_id = Rc::new(Cell::new(0));
    let starting = state.clone();
    let starting_id = navigation_id.clone();
    view.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let url = string(|out| args.Uri(out))?;
                if web_url(&url).is_some() {
                    let mut id = 0;
                    args.NavigationId(&mut id)?;
                    starting_id.set(id);
                    let mut page = starting.page.borrow_mut();
                    page.url = url;
                    page.loading = true;
                    page.error = None;
                    drop(page);
                    starting.report(None);
                }
            }
            Ok(())
        })),
        &mut token,
    )?;
    let completed = state.clone();
    view.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |view, args| {
            let (Some(view), Some(args)) = (view, args) else {
                return Ok(());
            };
            let mut id = 0;
            args.NavigationId(&mut id)?;
            if id != navigation_id.get() {
                return Ok(());
            }
            let mut success = BOOL::default();
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
            args.IsSuccess(&mut success)?;
            args.WebErrorStatus(&mut status)?;
            let mut page = completed.page.borrow_mut();
            page.loading = false;
            if page.error.is_none()
                && !success.as_bool()
                && status != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED
            {
                let certificate = matches!(
                    status,
                    COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
                        | COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS
                );
                let failure = Failure {
                    kind: if certificate { "certificate" } else { "failed" },
                    code: status.0,
                    description: format!("WebView2 ({})", status.0),
                    url: page.url.clone(),
                };
                page.error = Some(failure);
            }
            drop(page);
            refresh(&view, &completed)
        })),
        &mut token,
    )?;
    let source = state.clone();
    view.add_SourceChanged(
        &SourceChangedEventHandler::create(Box::new(move |view, _| {
            if let Some(view) = view {
                refresh(&view, &source)?;
            }
            Ok(())
        })),
        &mut token,
    )?;
    let title = state.clone();
    view.add_DocumentTitleChanged(
        &DocumentTitleChangedEventHandler::create(Box::new(move |view, _| {
            if let Some(view) = view {
                refresh(&view, &title)?;
            }
            Ok(())
        })),
        &mut token,
    )?;
    let history = state.clone();
    view.add_HistoryChanged(
        &HistoryChangedEventHandler::create(Box::new(move |view, _| {
            if let Some(view) = view {
                refresh(&view, &history)?;
            }
            Ok(())
        })),
        &mut token,
    )?;
    Ok(())
}

unsafe fn context_menu(
    environment: &ICoreWebView2Environment9,
    state: &Rc<PaneState>,
    args: &ICoreWebView2ContextMenuRequestedEventArgs,
) -> windows::core::Result<()> {
    let items = args.MenuItems()?;
    let mut count = 0;
    items.Count(&mut count)?;
    let mut copy = None;
    for index in (0..count).rev() {
        let item = items.GetValueAtIndex(index)?;
        if string(|out| item.Name(out))? == "copy" {
            copy = Some(item);
        }
        items.RemoveValueAtIndex(index)?;
    }
    let target = args.ContextMenuTarget()?;
    let mut has_link = BOOL::default();
    target.HasLinkUri(&mut has_link)?;
    let mut has_selection = BOOL::default();
    target.HasSelection(&mut has_selection)?;
    let language = state.app.state::<Languages>();
    let page = state.page.borrow().clone();
    let mut position = 0;
    let mut add =
        |key: &str, action: Option<MenuAction>, enabled: bool| -> windows::core::Result<()> {
            let caption = HSTRING::from(language.message(key));
            let kind = if action.is_some() {
                COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND
            } else {
                COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR
            };
            let item = environment.CreateContextMenuItem(&caption, None::<&IStream>, kind)?;
            if let Some(action) = action {
                item.SetIsEnabled(enabled)?;
                let state = state.clone();
                item.add_CustomItemSelected(
                    &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                        menu_action(&state, action.clone());
                        Ok(())
                    })),
                    &mut 0,
                )?;
            }
            items.InsertValueAtIndex(position, &item)?;
            position += 1;
            Ok(())
        };
    if has_link.as_bool() {
        if let Some(url) = web_url(&string(|out| target.LinkUri(out))?) {
            add(
                "web.openLinkHere",
                Some(MenuAction::Navigate(url.clone())),
                true,
            )?;
            add("web.openLinkOutside", Some(MenuAction::External(url)), true)?;
            add("", None, true)?;
        }
    }
    let copied_at = if has_selection.as_bool() {
        let text = string(|out| target.SelectionText(out))?
            .trim()
            .chars()
            .take(20_000)
            .collect::<String>();
        if text.is_empty() {
            None
        } else {
            let mut insertion = 0;
            items.Count(&mut insertion)?;
            add(
                "web.toIdea",
                Some(MenuAction::Keep("idea", text.clone())),
                true,
            )?;
            add("web.toTask", Some(MenuAction::Keep("task", text)), true)?;
            add("", None, true)?;
            Some(insertion)
        }
    } else {
        None
    };
    add("web.back", Some(MenuAction::Back), page.can_go_back)?;
    add(
        "web.forward",
        Some(MenuAction::Forward),
        page.can_go_forward,
    )?;
    add("web.reload", Some(MenuAction::Reload), true)?;
    if let (Some(index), Some(copy)) = (copied_at, copy) {
        items.InsertValueAtIndex(index, &copy)?;
    }
    Ok(())
}

unsafe fn download(
    state: &PaneState,
    args: ICoreWebView2DownloadStartingEventArgs,
) -> windows::core::Result<()> {
    args.SetHandled(true)?;
    let proposal = string(|out| args.ResultFilePath(out))?;
    let name = Path::new(&proposal)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
    let deferral = args.GetDeferral()?;
    choose_download(
        state,
        name,
        Box::new(move |path| {
            #[cfg(all(debug_assertions, feature = "native-smoke"))]
            if std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA").is_some() {
                eprintln!("WebView2 download: native save dialog returned {path:?}");
            }
            let accepted = path.is_some_and(|path| match stage_download(&args, path) {
                Ok(()) => true,
                Err(problem) => {
                    eprintln!("WebView2 download destination: {problem}");
                    false
                }
            });
            if !accepted {
                let _ = args.SetCancel(true);
            }
            if let Err(problem) = deferral.Complete() {
                eprintln!("WebView2 could not start the download: {problem}");
            }
        }),
    );
    Ok(())
}

unsafe fn stage_download(
    args: &ICoreWebView2DownloadStartingEventArgs,
    path: PathBuf,
) -> Result<(), String> {
    let replacement = DownloadReplacement::stage(path).map_err(error)?;
    let staged = HSTRING::from(replacement.staged_file().as_os_str());
    let pending = RefCell::new(Some(replacement));
    let operation = args.DownloadOperation().map_err(error)?;
    let inspect = cfg!(all(debug_assertions, feature = "native-smoke"))
        && std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA").is_some();
    operation
        .add_StateChanged(
            &StateChangedEventHandler::create(Box::new(move |operation, _| {
                let Some(operation) = operation else {
                    return Ok(());
                };
                let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                operation.State(&mut state)?;
                if state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                    return Ok(());
                }
                if let Some(replacement) = pending.borrow_mut().take() {
                    if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
                        if inspect {
                            eprintln!("WebView2 download completed");
                        }
                        if let Err(problem) = replacement.finish() {
                            eprintln!("New World download: {problem}");
                        }
                    } else {
                        let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON::default();
                        operation.InterruptReason(&mut reason)?;
                        if inspect || reason != COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED
                        {
                            eprintln!("WebView2 download interrupted ({})", reason.0);
                        }
                    }
                }
                Ok(())
            })),
            &mut 0,
        )
        .map_err(error)?;
    args.SetResultFilePath(&staged).map_err(error)
}

unsafe fn png(stream: &IStream) -> Result<String, String> {
    let mut stat = STATSTG::default();
    stream.Stat(&mut stat, STATFLAG_NONAME).map_err(error)?;
    let length = usize::try_from(stat.cbSize).map_err(error)?;
    if length == 0 {
        return Ok(String::new());
    }
    if length > 64 * 1024 * 1024 {
        return Err("WebView2 snapshot is too large".into());
    }
    stream.Seek(0, STREAM_SEEK_SET, None).map_err(error)?;
    let mut bytes = vec![0; length];
    let mut read = 0;
    stream
        .Read(
            bytes.as_mut_ptr().cast::<c_void>(),
            length as u32,
            Some(&mut read),
        )
        .ok()
        .map_err(error)?;
    if read as usize != length {
        return Err("WebView2 snapshot is incomplete".into());
    }
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}
