use super::{choose_download, lookup, menu_action, web_url, Failure, MenuAction, PaneState, Reply};
use crate::{error, language::Languages};
use base64::{engine::general_purpose::STANDARD, Engine};
use block2::{Block, RcBlock};
use objc2::{
    define_class, msg_send,
    rc::Retained,
    runtime::{AnyObject, Bool, NSObjectProtocol, ProtocolObject, Sel},
    sel, DefinedClass, MainThreadMarker, MainThreadOnly,
};
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSEvent, NSEventMask, NSEventModifierFlags,
    NSEventType, NSImage, NSMenu, NSMenuItem,
};
use objc2_foundation::{
    NSData, NSDictionary, NSError, NSHTTPURLResponse, NSObject, NSString, NSURLResponse, NSURL,
};
use objc2_web_kit::{
    WKDownload, WKDownloadDelegate, WKFrameInfo, WKNavigation, WKNavigationAction,
    WKNavigationActionPolicy, WKNavigationDelegate, WKNavigationResponse,
    WKNavigationResponsePolicy, WKPermissionDecision, WKSecurityOrigin, WKUIDelegate, WKWebView,
};
use serde_json::json;
use std::{cell::RefCell, collections::HashMap, fs, path::PathBuf, ptr::NonNull, rc::Rc};
use tauri::{Manager, WebviewWindow};
use wry::{WebView, WebViewBuilder, WebViewBuilderExtDarwin, WebViewExtMacOS};

pub(super) struct NativePane {
    pub view: WebView,
    _delegate: Retained<PaneDelegate>,
    monitor: Retained<AnyObject>,
}

struct Delegates {
    state: Rc<PaneState>,
    ui: Retained<ProtocolObject<dyn WKUIDelegate>>,
    replacements: Rc<RefCell<HashMap<usize, DownloadReplacement>>>,
}

struct DownloadReplacement {
    directory: tempfile::TempDir,
    target: PathBuf,
}

impl DownloadReplacement {
    fn stage(target: PathBuf) -> std::io::Result<Self> {
        let parent = target
            .parent()
            .ok_or_else(|| std::io::Error::other("Invalid download destination"))?;
        let directory = tempfile::tempdir_in(parent)?;
        Ok(Self { directory, target })
    }

    fn staged_file(&self) -> PathBuf {
        self.directory.path().join("attachment")
    }

    fn finish(self) -> std::io::Result<()> {
        fs::rename(self.staged_file(), &self.target)
    }
}

#[cfg(test)]
#[test]
fn keeps_the_old_download_until_the_replacement_finishes() {
    let directory = tempfile::tempdir().unwrap();
    let target = directory.path().join("download.txt");
    fs::write(&target, "old download").unwrap();
    let interrupted = DownloadReplacement::stage(target.clone()).unwrap();
    fs::write(interrupted.staged_file(), "partial").unwrap();
    drop(interrupted);
    assert_eq!(fs::read_to_string(&target).unwrap(), "old download");

    let complete = DownloadReplacement::stage(target.clone()).unwrap();
    fs::write(complete.staged_file(), "new download").unwrap();
    complete.finish().unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "new download");
}

fn download_id(download: &WKDownload) -> usize {
    std::ptr::from_ref(download) as usize
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Delegates]
    struct PaneDelegate;

    unsafe impl NSObjectProtocol for PaneDelegate {
        #[unsafe(method(respondsToSelector:))]
        fn responds(&self, selector: Sel) -> Bool {
            let inherited: Bool = unsafe { msg_send![super(self), respondsToSelector: selector] };
            Bool::from(inherited.as_bool() || self.ivars().ui.respondsToSelector(selector))
        }
    }

    impl PaneDelegate {
        #[unsafe(method_id(forwardingTargetForSelector:))]
        fn forward(&self, selector: Sel) -> Option<Retained<AnyObject>> {
            let ui = &self.ivars().ui;
            ui.respondsToSelector(selector).then(|| unsafe { Retained::cast_unchecked(ui.clone()) })
        }

        // WebKit before macOS 27 exposes these permission decisions through optional selectors.
        #[unsafe(method(_webView:requestGeolocationPermissionForOrigin:initiatedByFrame:decisionHandler:))]
        fn deny_legacy_location(&self, _view: &WKWebView, _origin: &WKSecurityOrigin, _frame: &WKFrameInfo, reply: &Block<dyn Fn(WKPermissionDecision)>) {
            reply.call((WKPermissionDecision::Deny,));
        }

        #[unsafe(method(webView:requestGeolocationPermissionForOrigin:initiatedByFrame:decisionHandler:))]
        fn deny_location(&self, _view: &WKWebView, _origin: &WKSecurityOrigin, _frame: &WKFrameInfo, reply: &Block<dyn Fn(WKPermissionDecision)>) {
            reply.call((WKPermissionDecision::Deny,));
        }

        #[unsafe(method(_webView:requestNotificationPermissionForSecurityOrigin:decisionHandler:))]
        fn deny_notification(&self, _view: &WKWebView, _origin: &WKSecurityOrigin, reply: &Block<dyn Fn(Bool)>) {
            reply.call((Bool::NO,));
        }

        #[unsafe(method(_webView:requestDisplayCapturePermissionForOrigin:initiatedByFrame:withSystemAudio:decisionHandler:))]
        fn deny_display(&self, _view: &WKWebView, _origin: &WKSecurityOrigin, _frame: &WKFrameInfo, _audio: Bool, reply: &Block<dyn Fn(isize)>) {
            reply.call((0,));
        }
    }

    unsafe impl WKUIDelegate for PaneDelegate {}

    unsafe impl WKNavigationDelegate for PaneDelegate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn policy(&self, _view: &WKWebView, action: &WKNavigationAction, reply: &Block<dyn Fn(WKNavigationActionPolicy)>) {
            let state = &self.ivars().state;
            let url = unsafe { url_string(action.request().URL().as_deref()) };
            let frame = unsafe { action.targetFrame() };
            let main = frame.as_ref().is_some_and(|frame| unsafe { frame.isMainFrame() });
            let blank_frame = frame.is_some() && !main && matches!(url.as_str(), "about:blank" | "about:srcdoc");
            let policy = if blank_frame {
                WKNavigationActionPolicy::Allow
            } else if web_url(&url).is_none() {
                if main { state.blocked(&url); }
                WKNavigationActionPolicy::Cancel
            } else if unsafe { action.shouldPerformDownload() } {
                WKNavigationActionPolicy::Download
            } else {
                if main {
                    let mut page = state.page.borrow_mut();
                    page.url = url;
                    page.loading = true;
                    page.error = None;
                    drop(page);
                    state.report(None);
                }
                WKNavigationActionPolicy::Allow
            };
            reply.call((policy,));
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn response(&self, _view: &WKWebView, response: &WKNavigationResponse, reply: &Block<dyn Fn(WKNavigationResponsePolicy)>) {
            let raw = unsafe { response.response() };
            let url = url_string(raw.URL().as_deref());
            let policy = if web_url(&url).is_none() {
                WKNavigationResponsePolicy::Cancel
            } else if unsafe { response.canShowMIMEType() } && !is_attachment(&raw) {
                WKNavigationResponsePolicy::Allow
            } else {
                WKNavigationResponsePolicy::Download
            };
            reply.call((policy,));
        }

        #[unsafe(method(webView:didCommitNavigation:))]
        fn committed(&self, view: &WKWebView, _navigation: Option<&WKNavigation>) {
            refresh(view, &self.ivars().state, true);
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn finished(&self, view: &WKWebView, _navigation: Option<&WKNavigation>) {
            refresh(view, &self.ivars().state, false);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed_before_load(&self, view: &WKWebView, _navigation: Option<&WKNavigation>, issue: &NSError) {
            failure(view, &self.ivars().state, issue);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn failed_after_load(&self, view: &WKWebView, _navigation: Option<&WKNavigation>, issue: &NSError) {
            failure(view, &self.ivars().state, issue);
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        fn download_action(&self, _view: &WKWebView, _action: &WKNavigationAction, download: &WKDownload) {
            unsafe { download.setDelegate(Some(ProtocolObject::from_ref(self))); }
        }

        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        fn download_response(&self, _view: &WKWebView, _response: &WKNavigationResponse, download: &WKDownload) {
            unsafe { download.setDelegate(Some(ProtocolObject::from_ref(self))); }
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn process_ended(&self, view: &WKWebView) {
            unsafe { view.reload(); }
        }
    }

    unsafe impl WKDownloadDelegate for PaneDelegate {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn destination(&self, download: &WKDownload, _response: &NSURLResponse, name: &NSString, reply: &Block<dyn Fn(*mut NSURL)>) {
            let reply = reply.copy();
            let id = download_id(download);
            let replacements = self.ivars().replacements.clone();
            let name = name.to_string();
            let name = std::path::Path::new(&name).file_name().and_then(|name| name.to_str()).unwrap_or("download");
            choose_download(&self.ivars().state, name, Box::new(move |path| {
                let path = path.and_then(|path| match fs::symlink_metadata(&path) {
                    Err(problem) if problem.kind() == std::io::ErrorKind::NotFound => Some(path),
                    Ok(info) if info.is_file() || info.is_symlink() => {
                        // WebKit requires a new download path. Keep the old file until the transfer finishes.
                        let replacement = DownloadReplacement::stage(path).ok()?;
                        let staged = replacement.staged_file();
                        replacements.borrow_mut().insert(id, replacement);
                        Some(staged)
                    }
                    _ => None,
                });
                let url = path.as_deref().and_then(|path| path.to_str())
                    .map(|path| NSURL::fileURLWithPath(&NSString::from_str(path)));
                let ptr = url.as_ref().map_or(std::ptr::null_mut(), |url| Retained::as_ptr(url).cast_mut());
                reply.call((ptr,));
            }));
        }

        #[unsafe(method(downloadDidFinish:))]
        fn download_finished(&self, download: &WKDownload) {
            if let Some(replacement) = self.ivars().replacements.borrow_mut().remove(&download_id(download)) {
                if let Err(problem) = replacement.finish() {
                    eprintln!("New World download: {problem}");
                }
            }
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn download_failed(&self, download: &WKDownload, _issue: &NSError, _resume: Option<&NSData>) {
            self.ivars().replacements.borrow_mut().remove(&download_id(download));
        }
    }
);

impl NativePane {
    pub(super) fn new(window: &WebviewWindow, state: Rc<PaneState>) -> Result<Self, String> {
        let title = state.clone();
        let view = super::configure(WebViewBuilder::new(), &state)
            .with_allow_link_preview(false)
            .with_initialization_script_for_main_only(CLIPBOARD_READ_POLICY, false)
            .with_document_title_changed_handler(move |value| {
                let mut page = title.page.borrow_mut();
                if page.error.is_none() {
                    page.title = value;
                }
                drop(page);
                title.report(None);
            })
            .build_as_child(window)
            .map_err(error)?;
        let native = view.webview();
        let main = MainThreadMarker::new().ok_or("AppKit main thread is unavailable")?;
        if unsafe { native.configuration().websiteDataStore().isPersistent() } {
            return Err("WebKit did not create a private data store".into());
        }
        let ui = unsafe { native.UIDelegate() }.ok_or("A WebKit UI delegate is required")?;
        let delegate: Retained<PaneDelegate> = unsafe {
            msg_send![
                super(main.alloc::<PaneDelegate>().set_ivars(Delegates {
                    state: state.clone(),
                    ui,
                    replacements: Rc::new(RefCell::new(HashMap::new())),
                })),
                init
            ]
        };
        unsafe {
            native.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            native.setUIDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        }
        let monitor = monitor_events(main, &state)?;
        Ok(Self {
            view,
            _delegate: delegate,
            monitor,
        })
    }

    pub(super) fn control(&self, action: &str) -> Result<(), String> {
        let native = self.view.webview();
        unsafe {
            match action {
                "back" => {
                    native.goBack();
                }
                "forward" => {
                    native.goForward();
                }
                "reload" => {
                    native.reload();
                }
                "stop" => native.stopLoading(),
                _ => return Err("Invalid browser control".into()),
            }
        }
        Ok(())
    }

    pub(super) fn evaluate(
        &self,
        script: &str,
        callback: impl FnOnce(String) + 'static,
    ) -> Result<(), String> {
        evaluate(&self.view.webview(), script, callback);
        Ok(())
    }

    pub(super) fn capture(&self, reply: Reply) {
        let Some(main) = MainThreadMarker::new() else {
            return reply(Err("AppKit main thread is unavailable".into()));
        };
        let reply = RefCell::new(Some(reply));
        let callback = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
            let result = unsafe {
                if let Some(error) = error.as_ref() {
                    Err(error.localizedDescription().to_string())
                } else {
                    png(main, image.as_ref()).map(|value| json!(value))
                }
            };
            if let Some(reply) = reply.borrow_mut().take() {
                reply(result);
            }
        });
        unsafe {
            self.view
                .webview()
                .takeSnapshotWithConfiguration_completionHandler(None, &callback);
        }
    }
}

impl Drop for NativePane {
    fn drop(&mut self) {
        unsafe {
            NSEvent::removeMonitor(&self.monitor);
        }
    }
}

const CLIPBOARD_READ_POLICY: &str = r#"
(() => {
  if (typeof Clipboard !== 'undefined') {
    for (const method of ['read', 'readText']) Object.defineProperty(Clipboard.prototype, method, {
      value: () => Promise.reject(new DOMException('Clipboard access is denied', 'NotAllowedError')),
      writable: false, configurable: false,
    });
  }
})();
"#;

fn url_string(url: Option<&NSURL>) -> String {
    url.and_then(|url| url.absoluteString())
        .map(|text| text.to_string())
        .unwrap_or_default()
}

fn is_attachment(response: &NSURLResponse) -> bool {
    response
        .downcast_ref::<NSHTTPURLResponse>()
        .and_then(|response| {
            response.valueForHTTPHeaderField(&NSString::from_str("Content-Disposition"))
        })
        .is_some_and(|disposition| {
            disposition
                .to_string()
                .split(';')
                .next()
                .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("attachment"))
        })
}

fn refresh(view: &WKWebView, state: &PaneState, loading: bool) {
    let mut page = state.page.borrow_mut();
    unsafe {
        page.loading = loading;
        page.can_go_back = view.canGoBack();
        page.can_go_forward = view.canGoForward();
        let url = url_string(view.URL().as_deref());
        if page.error.is_none() && web_url(&url).is_some() {
            page.url = url;
            page.title = view
                .title()
                .map(|title| title.to_string())
                .unwrap_or_default();
        }
    }
    drop(page);
    state.report(None);
}

fn failure(view: &WKWebView, state: &PaneState, issue: &NSError) {
    let code = issue.code();
    if code != -999 && !(code == 102 && issue.domain().to_string() == "WebKitErrorDomain") {
        let mut page = state.page.borrow_mut();
        page.error = Some(Failure {
            kind: if (-1206..=-1200).contains(&code) {
                "certificate"
            } else {
                "failed"
            },
            code: code as i32,
            description: issue.localizedDescription().to_string(),
            url: page.url.clone(),
        });
    }
    refresh(view, state, false);
}

fn evaluate(view: &WKWebView, script: &str, callback: impl FnOnce(String) + 'static) {
    let callback = RefCell::new(Some(callback));
    let block = RcBlock::new(move |result: *mut AnyObject, _error: *mut NSError| {
        let value = unsafe { result.as_ref() }
            .and_then(|value| value.downcast_ref::<NSString>())
            .map(|text| json!(text.to_string()).to_string())
            .unwrap_or_default();
        if let Some(callback) = callback.borrow_mut().take() {
            callback(value);
        }
    });
    unsafe {
        view.evaluateJavaScript_completionHandler(&NSString::from_str(script), Some(&block));
    }
}

fn png(main: MainThreadMarker, image: Option<&NSImage>) -> Result<String, String> {
    let data = image
        .and_then(|image| image.TIFFRepresentation())
        .ok_or("WebKit snapshot was empty")?;
    let image =
        NSBitmapImageRep::initWithData(main.alloc(), &data).ok_or("WebKit snapshot was invalid")?;
    let data = unsafe {
        image.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }
    .ok_or("Could not convert the WebKit snapshot to PNG")?;
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(data.to_vec())
    ))
}

fn monitor_events(
    main: MainThreadMarker,
    state: &Rc<PaneState>,
) -> Result<Retained<AnyObject>, String> {
    let state = state.clone();
    let block = RcBlock::new(move |pointer: NonNull<NSEvent>| {
        let Ok(pane) = lookup(&state.id) else {
            return pointer.as_ptr();
        };
        let view = pane.native.view.webview();
        let event = unsafe { pointer.as_ref() };
        if view.isHiddenOrHasHiddenAncestor()
            || event.window(main).as_deref() != view.window().as_deref()
        {
            return pointer.as_ptr();
        }
        let point = view.convertPoint_fromView(event.locationInWindow(), None);
        let bounds = view.bounds();
        if !(0.0..bounds.size.width).contains(&point.x)
            || !(0.0..bounds.size.height).contains(&point.y)
        {
            return pointer.as_ptr();
        }
        state.focus();
        let right_click = event.r#type() == NSEventType::RightMouseDown
            || event
                .modifierFlags()
                .contains(NSEventModifierFlags::Control);
        if right_click {
            let y = if view.isFlipped() {
                point.y
            } else {
                bounds.size.height - point.y
            };
            let event =
                unsafe { Retained::retain(pointer.as_ptr()) }.expect("AppKit owns the mouse event");
            inspect_context(main, &view, state.clone(), event, point.x, y);
            std::ptr::null_mut()
        } else {
            pointer.as_ptr()
        }
    });
    unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown,
            &block,
        )
    }
    .ok_or_else(|| "Could not observe mouse actions in the web pane".into())
}

fn inspect_context(
    main: MainThreadMarker,
    view: &WKWebView,
    state: Rc<PaneState>,
    event: Retained<NSEvent>,
    x: f64,
    y: f64,
) {
    let zoom = unsafe { view.pageZoom() };
    let script = format!(
        r#"JSON.stringify([document.elementFromPoint({}, {})?.closest('a[href]')?.href || '', String(getSelection()).trim().slice(0, 20000)])"#,
        x / zoom,
        y / zoom
    );
    evaluate(view, &script, move |json| {
        let Ok(pane) = lookup(&state.id) else { return };
        let items = serde_json::from_str::<String>(&json)
            .ok()
            .and_then(|text| serde_json::from_str::<[String; 2]>(&text).ok());
        let [link, text] = items.unwrap_or_default();
        context_menu(
            main,
            &pane.native.view.webview(),
            &event,
            state,
            &link,
            text,
        );
    });
}

struct MenuItems {
    state: Rc<PaneState>,
    actions: RefCell<Vec<MenuAction>>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = MenuItems]
    struct ContextActions;

    impl ContextActions {
        #[unsafe(method(performWebMenuAction:))]
        fn select_item(&self, item: &NSMenuItem) {
            if let Some(action) = self.ivars().actions.borrow().get(item.tag() as usize) {
                menu_action(&self.ivars().state, action.clone());
            }
        }
    }
);

fn context_menu(
    main: MainThreadMarker,
    view: &WKWebView,
    event: &NSEvent,
    state: Rc<PaneState>,
    link: &str,
    text: String,
) {
    let empty = NSString::from_str("");
    let menu = NSMenu::initWithTitle(main.alloc(), &empty);
    menu.setAutoenablesItems(false);
    let target: Retained<ContextActions> = unsafe {
        msg_send![
            super(main.alloc::<ContextActions>().set_ivars(MenuItems {
                state: state.clone(),
                actions: RefCell::new(Vec::new())
            })),
            init
        ]
    };
    let language = state.app.state::<Languages>();
    let item = |key, selector, recipient: &AnyObject, enabled| {
        let title = NSString::from_str(&language.message(key));
        let item = unsafe {
            NSMenuItem::initWithTitle_action_keyEquivalent(
                main.alloc(),
                &title,
                Some(selector),
                &empty,
            )
        };
        unsafe {
            item.setTarget(Some(recipient));
        }
        item.setEnabled(enabled);
        menu.addItem(&item);
        item
    };
    let add = |key, action, enabled| {
        let item = item(key, sel!(performWebMenuAction:), &target, enabled);
        let mut actions = target.ivars().actions.borrow_mut();
        item.setTag(actions.len() as isize);
        actions.push(action);
    };
    if let Some(link) = web_url(link) {
        add("web.openLinkHere", MenuAction::Navigate(link.clone()), true);
        add("web.openLinkOutside", MenuAction::External(link), true);
        menu.addItem(&NSMenuItem::separatorItem(main));
    }
    if !text.is_empty() {
        item("main.copy", sel!(copy:), view, true);
        add("web.toIdea", MenuAction::Keep("idea", text.clone()), true);
        add("web.toTask", MenuAction::Keep("task", text), true);
        menu.addItem(&NSMenuItem::separatorItem(main));
    }
    let page = state.page.borrow().clone();
    add("web.back", MenuAction::Back, page.can_go_back);
    add("web.forward", MenuAction::Forward, page.can_go_forward);
    add("web.reload", MenuAction::Reload, true);
    NSMenu::popUpContextMenu_withEvent_forView(&menu, event, view);
}
