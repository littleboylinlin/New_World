#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "macos")]
use macos::NativePane;
#[cfg(windows)]
use windows::NativePane;

use crate::error;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    rc::Rc,
};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;
use uuid::Uuid;
use wry::{
    dpi::{PhysicalPosition, PhysicalSize},
    NewWindowResponse, PermissionResponse, Rect, WebViewBuilder,
};

type Result = std::result::Result<Value, String>;
type Reply = Box<dyn FnOnce(Result)>;
type DownloadReply = Box<dyn FnOnce(Option<PathBuf>)>;

struct Pane {
    native: NativePane,
    state: Rc<PaneState>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    url: String,
    title: String,
    loading: bool,
    can_go_back: bool,
    can_go_forward: bool,
    error: Option<Failure>,
}

#[derive(Clone, Serialize)]
struct Failure {
    kind: &'static str,
    code: i32,
    description: String,
    url: String,
}

struct PaneState {
    id: String,
    app: AppHandle,
    page: RefCell<Page>,
}

impl PaneState {
    fn value(&self) -> Value {
        let mut value = json!(*self.page.borrow());
        value["id"] = json!(&self.id);
        value
    }

    fn report(&self, extra: Option<(&str, Value)>) {
        let mut packet = self.value();
        if let Some((key, value)) = extra {
            packet[key] = value;
        }
        let _ = self.app.emit_to("main", "new-world:web-state", packet);
    }

    fn blocked(&self, url: &str) {
        self.report(Some((
            "blocked",
            json!(url.chars().take(200).collect::<String>()),
        )));
    }

    fn focus(&self) {
        self.report(Some(("focused", json!(true))));
    }
}

struct Download {
    pane: String,
    reply: DownloadReply,
}

struct DownloadReplacement {
    _directory: tempfile::TempDir,
    staged: PathBuf,
    target: PathBuf,
}

impl DownloadReplacement {
    fn stage(target: PathBuf) -> io::Result<Self> {
        let parent = target
            .parent()
            .ok_or_else(|| io::Error::other("Invalid download destination"))?;
        let name = target
            .file_name()
            .ok_or_else(|| io::Error::other("Invalid download filename"))?;
        let directory = tempfile::tempdir_in(parent)?;
        let staged = directory.path().join(name);
        Ok(Self {
            _directory: directory,
            staged,
            target,
        })
    }

    fn staged_file(&self) -> &Path {
        &self.staged
    }

    fn finish(self) -> io::Result<()> {
        fs::rename(&self.staged, &self.target)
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

thread_local! {
    static PANES: RefCell<BTreeMap<String, Rc<Pane>>> = const { RefCell::new(BTreeMap::new()) };
    static DOWNLOADS: RefCell<BTreeMap<Uuid, Download>> = const { RefCell::new(BTreeMap::new()) };
}

fn web_url(input: &str) -> Option<Url> {
    if input.len() > 8192 {
        return None;
    }
    let url = Url::parse(input).ok()?;
    (url.has_host() && matches!(url.scheme(), "http" | "https")).then_some(url)
}

fn lookup(id: &str) -> std::result::Result<Rc<Pane>, String> {
    PANES
        .with_borrow(|panes| panes.get(id).cloned())
        .ok_or_else(|| "No such web pane".into())
}

fn on_main<F>(app: &AppHandle, run: F)
where
    F: FnOnce() + Send + 'static,
{
    // Native load callbacks can fire while a WebView method is still on the stack.
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = handle.run_on_main_thread(run);
    });
}

fn create(window: &WebviewWindow, id: &str) -> Result {
    if PANES.with_borrow(|panes| panes.contains_key(id)) {
        return Err("The web pane already exists".into());
    }
    let state = Rc::new(PaneState {
        id: id.into(),
        app: window.app_handle().clone(),
        page: RefCell::new(Page::default()),
    });
    // A raw child WebView has no app protocol, initialization script or invoke handler.
    let native = NativePane::new(window, state.clone())?;
    PANES.with_borrow_mut(|panes| panes.insert(id.into(), Rc::new(Pane { native, state })));
    Ok(json!({ "partition": id }))
}

fn configure<'a>(builder: WebViewBuilder<'a>, state: &Rc<PaneState>) -> WebViewBuilder<'a> {
    let owner = state.clone();
    let popup = state.clone();
    builder
        .with_incognito(true)
        .with_visible(false)
        .with_focused(false)
        .with_bounds(Rect {
            position: PhysicalPosition::new(0, 0).into(),
            size: PhysicalSize::new(1, 1).into(),
        })
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_navigation_handler(move |url| {
            if web_url(&url).is_some() {
                true
            } else {
                owner.blocked(&url);
                false
            }
        })
        .with_new_window_req_handler(move |url, _| {
            if let Some(url) = web_url(&url) {
                menu_action(&popup, MenuAction::Navigate(url));
            } else {
                popup.blocked(&url);
            }
            NewWindowResponse::Deny
        })
}

fn close(id: &str) {
    let downloads = DOWNLOADS.with_borrow(|items| {
        items
            .iter()
            .filter_map(|(key, item)| (item.pane == id).then_some(*key))
            .collect::<Vec<_>>()
    });
    for key in downloads {
        if let Some(item) = DOWNLOADS.with_borrow_mut(|items| items.remove(&key)) {
            (item.reply)(None);
        }
    }
    let pane = PANES.with_borrow_mut(|panes| panes.remove(id));
    drop(pane);
}

pub fn close_all() {
    for id in PANES.with_borrow(|panes| panes.keys().cloned().collect::<Vec<_>>()) {
        close(&id);
    }
}

fn choose_download(state: &PaneState, name: &str, reply: DownloadReply) {
    #[cfg(all(target_os = "macos", debug_assertions, feature = "native-smoke"))]
    if let Some(path) = crate::native_smoke::download_path(&state.app) {
        reply(Some(path));
        return;
    }
    let Some(window) = state.app.get_webview_window("main") else {
        reply(None);
        return;
    };
    let key = Uuid::new_v4();
    DOWNLOADS.with_borrow_mut(|items| {
        items.insert(
            key,
            Download {
                pane: state.id.clone(),
                reply,
            },
        )
    });
    let mut dialog = state
        .app
        .dialog()
        .file()
        .set_parent(&window)
        .set_file_name(name);
    if let Some(folder) = dirs::download_dir().filter(|folder| folder.is_dir()) {
        dialog = dialog.set_directory(folder);
    }
    let app = state.app.clone();
    dialog.save_file(move |path| {
        let _ = app.run_on_main_thread(move || {
            if let Some(item) = DOWNLOADS.with_borrow_mut(|items| items.remove(&key)) {
                (item.reply)(path.and_then(|file| file.into_path().ok()));
            }
        });
    });
}

#[derive(Clone)]
enum MenuAction {
    Navigate(Url),
    External(Url),
    Keep(&'static str, String),
    Back,
    Forward,
    Reload,
}

fn menu_action(state: &PaneState, action: MenuAction) {
    let id = state.id.clone();
    on_main(&state.app, move || {
        let Ok(pane) = lookup(&id) else { return };
        let _ = match action {
            MenuAction::Navigate(url) => pane.native.view.load_url(url.as_str()).map_err(error),
            MenuAction::External(url) => pane
                .state
                .app
                .opener()
                .open_url(url.as_str(), None::<&str>)
                .map_err(error),
            MenuAction::Keep(kind, text) => {
                keep(&pane.state, kind, &text);
                Ok(())
            }
            MenuAction::Back => pane.native.control("back"),
            MenuAction::Forward => pane.native.control("forward"),
            MenuAction::Reload => pane.native.control("reload"),
        };
    });
}

fn keep(state: &PaneState, kind: &str, text: &str) {
    let text: String = text.trim().chars().take(20_000).collect();
    if text.is_empty() {
        return;
    }
    let page = state.page.borrow();
    let _ = state.app.emit_to(
        "main",
        "new-world:web-keep",
        json!({
            "type": "web-keep", "id": state.id, "kind": kind, "text": text,
            "title": page.title.chars().take(300).collect::<String>(), "url": page.url,
        }),
    );
}

fn read_page(pane: &Pane, action: &str, kind: Option<&str>, reply: Reply) {
    let script = match action {
        "pageText" => {
            r#"String(document.body ? (document.body.innerText || document.body.textContent || '') : '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 200000)"#
        }
        _ => "String(globalThis.getSelection ? getSelection() : '').trim().slice(0, 20000)",
    };
    let result = Rc::new(RefCell::new(Some(reply)));
    let complete = result.clone();
    let state = pane.state.clone();
    let action = action.to_owned();
    let kind = if kind == Some("task") { "task" } else { "idea" };
    let started = pane.native.evaluate(script, move |value| {
        let text = serde_json::from_str::<String>(&value).unwrap_or_default();
        let page = state.page.borrow().clone();
        let value = match action.as_str() {
            "pageText" => json!({ "text": text, "title": page.title.chars().take(300).collect::<String>(), "url": page.url }),
            "keep" => { keep(&state, kind, &text); Value::Null }
            _ => json!(text),
        };
        if let Some(reply) = complete.borrow_mut().take() { reply(Ok(value)) }
    });
    if let Err(problem) = started {
        if let Some(reply) = result.borrow_mut().take() {
            reply(Err(error(problem)))
        }
    }
}

fn place(pane: &Pane, args: &[Value]) -> Result {
    let bounds = args.first().unwrap_or(&Value::Null);
    let ratio = args
        .get(2)
        .and_then(Value::as_f64)
        .filter(|ratio| (0.25..=8.0).contains(ratio))
        .unwrap_or(1.0);
    let number = |key: &str| {
        bounds[key]
            .as_f64()
            .filter(|n| n.is_finite() && n.abs() <= 20000.0)
    };
    let visible = match (number("x"), number("y"), number("width"), number("height")) {
        (Some(x), Some(y), Some(width), Some(height)) if width >= 1.0 && height >= 1.0 => {
            pane.native
                .view
                .set_bounds(Rect {
                    position: PhysicalPosition::new(
                        (x * ratio).round() as i32,
                        (y * ratio).round() as i32,
                    )
                    .into(),
                    size: PhysicalSize::new(
                        (width * ratio).round() as u32,
                        (height * ratio).round() as u32,
                    )
                    .into(),
                })
                .map_err(error)?;
            args.get(1).and_then(Value::as_bool).unwrap_or(false)
        }
        _ => false,
    };
    pane.native.view.set_visible(visible).map_err(error)?;
    Ok(Value::Null)
}

fn perform(pane: &Pane, action: &str, args: &[Value]) -> Result {
    match action {
        "navigate" => {
            let input = args.first().and_then(Value::as_str).unwrap_or_default();
            let Some(url) = web_url(input) else {
                pane.state.blocked(input);
                return Ok(json!(false));
            };
            pane.native.view.load_url(url.as_str()).map_err(error)?;
            Ok(json!(true))
        }
        "place" => place(pane, args),
        "state" => Ok(pane.state.value()),
        "focus" => {
            pane.native.view.focus().map_err(error)?;
            pane.state.focus();
            Ok(Value::Null)
        }
        "openOutside" => {
            if let Some(url) = web_url(&pane.state.page.borrow().url) {
                pane.state
                    .app
                    .opener()
                    .open_url(url.as_str(), None::<&str>)
                    .map_err(error)?;
            }
            Ok(Value::Null)
        }
        "back" | "forward" | "reload" | "stop" => pane.native.control(action).map(|_| Value::Null),
        _ => Err("Invalid web pane action".into()),
    }
}

fn dispatch(window: &WebviewWindow, args: &[Value], reply: Reply) {
    let [Value::String(action), Value::String(id), rest @ ..] = args else {
        return reply(Err("Invalid web pane request".into()));
    };
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return reply(Err("Invalid web pane name".into()));
    }
    match action.as_str() {
        "create" => reply(create(window, id)),
        "close" => {
            close(id);
            reply(Ok(Value::Null))
        }
        action => match lookup(id) {
            Err(problem) => reply(Err(problem)),
            Ok(pane) => match action {
                "capture" => pane.native.capture(reply),
                "selection" | "pageText" | "keep" => {
                    read_page(&pane, action, rest.first().and_then(Value::as_str), reply)
                }
                _ => reply(perform(&pane, action, rest)),
            },
        },
    }
}

pub async fn call(window: &WebviewWindow, args: Vec<Value>) -> Result {
    let (send, receive) = oneshot::channel();
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            dispatch(
                &owner,
                &args,
                Box::new(move |value| {
                    let _ = send.send(value);
                }),
            )
        })
        .map_err(error)?;
    receive.await.map_err(error)?
}
