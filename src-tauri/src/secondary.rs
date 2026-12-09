use crate::{error, language::Languages, shell};
use regex::Regex;
use serde_json::{json, Value};
use std::sync::{LazyLock, Mutex};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow, Window, WindowEvent};
use uuid::Uuid;

const UUID: &str = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const CARD: &str = "card=[a-zA-Z0-9%*+._-]{1,2300}";
static READING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^#/compare/(original|reference)/[0-9a-f-]{36}/(file|[0-9a-f-]{36}/[0-9a-f-]{36})$")
        .unwrap()
});
static STORY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"^#/story-settings/(original|reference)/{UUID}(?:\?edition={UUID}&chapter={UUID}(?:&{CARD})?|\?{CARD})?$")).unwrap()
});
static JUMP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^#/(original|reference)/([0-9a-f-]{36})/(original|[0-9a-f-]{36})\?storyJump=[0-9a-f-]{36}$").unwrap()
});

#[derive(Default)]
pub struct Secondary(Mutex<Vec<Story>>);

struct Story {
    label: String,
    scope: String,
    ready: bool,
    pending: Option<String>,
}

fn scope(hash: &str) -> &str {
    hash.split('?').next().unwrap_or_default()
}

fn open_story(app: &AppHandle, hash: &str) -> Result<(), String> {
    let label = format!("story-{}", Uuid::new_v4());
    let state = app.state::<Secondary>();
    state.0.lock().unwrap().push(Story {
        label: label.clone(),
        scope: scope(hash).into(),
        ready: false,
        pending: None,
    });
    let title = app.state::<Languages>().message("story.title");
    let window = shell::build_window(app, &label, &format!("index.html{hash}"), move |window| {
        window
            .title(title)
            .inner_size(1060.0, 760.0)
            .min_inner_size(420.0, 420.0)
    });
    if let Err(problem) = window {
        state.0.lock().unwrap().retain(|story| story.label != label);
        return Err(error(problem));
    }
    Ok(())
}

pub fn active(app: &AppHandle, label: &str) -> bool {
    app.state::<Secondary>()
        .0
        .lock()
        .unwrap()
        .iter()
        .any(|story| story.label == label)
}

pub fn call(window: &WebviewWindow, method: &str, value: &Value) -> Result<Value, String> {
    let app = window.app_handle();
    let state = app.state::<Secondary>();
    if method == "reportStoryReady" {
        if let Some(story) = state
            .0
            .lock()
            .unwrap()
            .iter_mut()
            .find(|story| story.label == window.label())
        {
            story.ready = true;
            if let Some(context) = story.pending.take() {
                window
                    .emit_to(window.label(), "new-world:story-context", context)
                    .map_err(error)?;
            }
        }
        return Ok(Value::Null);
    }
    let hash = value.as_str().ok_or("Invalid window route")?;
    match method {
        "openReadingWindow" if READING.is_match(hash) => {
            let label = format!("reading-{}", Uuid::new_v4());
            let position = window.outer_position().ok().map(|position| {
                let offset = (app
                    .webview_windows()
                    .keys()
                    .filter(|label| label.starts_with("reading-"))
                    .count() as i32
                    + 1)
                    * 36;
                let scale = window.scale_factor().unwrap_or(1.0);
                PhysicalPosition::new(position.x + offset, position.y + offset)
                    .to_logical::<f64>(scale)
            });
            shell::build_window(app, &label, &format!("index.html{hash}"), move |window| {
                let window = window.inner_size(760.0, 820.0).min_inner_size(360.0, 320.0);
                if let Some(position) = position {
                    window.position(position.x, position.y)
                } else {
                    window
                }
            })
            .map_err(error)?;
        }
        "openStorySettings" if STORY.is_match(hash) => {
            let mut all = state.0.lock().unwrap();
            let front = all
                .iter()
                .rfind(|story| story.scope == scope(hash))
                .map(|story| story.label.clone());
            if let Some(front) = front {
                for story in all.iter_mut().filter(|story| story.scope == scope(hash)) {
                    let context = if story.label == front {
                        hash
                    } else {
                        hash.split("&card=")
                            .next()
                            .unwrap_or(hash)
                            .split("?card=")
                            .next()
                            .unwrap_or(hash)
                    };
                    if story.ready {
                        let _ =
                            app.emit_to(story.label.as_str(), "new-world:story-context", context);
                    } else {
                        story.pending = Some(context.into());
                    }
                }
                drop(all);
                if let Some(existing) = app.get_webview_window(&front) {
                    let _ = existing.unminimize();
                    existing.set_focus().map_err(error)?;
                }
            } else {
                drop(all);
                open_story(app, hash)?;
            }
        }
        "newStoryWindow" if STORY.is_match(hash) => {
            if !state
                .0
                .lock()
                .unwrap()
                .iter()
                .any(|story| story.label == window.label() && story.scope == scope(hash))
            {
                return Err("Invalid story window scope".into());
            }
            open_story(app, hash)?;
        }
        "openStoryEditor" => {
            if hash != "#/settings/ai" {
                let target = JUMP.captures(hash).ok_or("Invalid story editor route")?;
                let allowed = state
                    .0
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|story| story.label == window.label())
                    .and_then(|story| story.scope.strip_prefix("#/story-settings/"))
                    .and_then(|scope| scope.split_once('/'))
                    .is_some_and(|(library, book)| {
                        library == &target[1] && (book == &target[2] || &target[3] == "original")
                    });
                if !allowed {
                    return Err("Invalid story editor scope".into());
                }
            }
            shell::command(app, json!({ "type": "open", "hash": hash }), true);
        }
        _ => return Err("Invalid window route".into()),
    }
    Ok(Value::Null)
}

pub fn window_event(window: &Window, event: &WindowEvent) {
    if !window.label().starts_with("story-") {
        return;
    }
    if !matches!(event, WindowEvent::Destroyed | WindowEvent::Focused(true)) {
        return;
    }
    let state = window.state::<Secondary>();
    let mut stories = state.0.lock().unwrap();
    if let Some(index) = stories
        .iter()
        .position(|story| story.label == window.label())
    {
        let story = stories.remove(index);
        if matches!(event, WindowEvent::Focused(true)) {
            stories.push(story);
        }
    }
}
