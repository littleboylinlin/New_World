use crate::{error, shell, vault, write_json, Paths};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager, WebviewWindow};
use tokio::sync::{oneshot, watch, Mutex as AsyncMutex};
use uuid::Uuid;

pub const LABEL: &str = "provider";
const METHODS: [&str; 9] = [
    "getConfig",
    "saveProfile",
    "deleteProfile",
    "setRouting",
    "exportConfig",
    "importConfig",
    "testConnection",
    "listModels",
    "resolveProfile",
];

pub struct Provider {
    host: watch::Sender<Option<Channel<Value>>>,
    creating_host: AsyncMutex<()>,
    pending: Mutex<HashMap<Uuid, oneshot::Sender<Value>>>,
    state_file: Mutex<()>,
}

impl Default for Provider {
    fn default() -> Self {
        Self {
            host: watch::channel(None).0,
            creating_host: AsyncMutex::new(()),
            pending: Mutex::new(HashMap::new()),
            state_file: Mutex::new(()),
        }
    }
}

fn open_host(app: &AppHandle) -> tauri::Result<()> {
    shell::build_window(app, LABEL, "index.html", |window| {
        window.visible(false).skip_taskbar(true)
    })?;
    Ok(())
}

#[tauri::command]
pub fn provider_connect(window: WebviewWindow, channel: Channel<Value>) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Invalid provider host".into());
    }
    window.state::<Provider>().host.send_replace(Some(channel));
    Ok(())
}

#[tauri::command]
pub fn provider_result(window: WebviewWindow, id: String, result: Value) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("Invalid provider host".into());
    }
    let id = Uuid::parse_str(&id).map_err(error)?;
    if let Some(sender) = window
        .state::<Provider>()
        .pending
        .lock()
        .unwrap()
        .remove(&id)
    {
        let _ = sender.send(result);
    }
    Ok(())
}

fn story_feature(value: &Value) -> bool {
    matches!(
        value["feature"].as_str(),
        Some("extension:storyExtract" | "extension:storyCheck")
    )
}

pub async fn dispatch(
    window: &WebviewWindow,
    operation: &str,
    args: &[Value],
) -> Result<Value, String> {
    let main = window.label() == "main";
    let allowed = match (operation, args) {
        ("providerCall", [method, Value::Array(input)]) => method.as_str().is_some_and(|method| {
            let story_read = method == "getConfig"
                || (method == "resolveProfile"
                    && input.first().is_some_and(|route| {
                        story_feature(route) || route["feature"] == "bookSummary"
                    }));
            METHODS.contains(&method) && (main || story_read)
        }),
        ("providerStart", [id, request]) => valid_id(id) && (main || story_feature(request)),
        ("providerNext" | "providerCancel" | "providerRelease", [id]) => valid_id(id),
        _ => false,
    };
    if !allowed {
        return Ok(match operation {
            "providerCall" => json!({ "ok": false, "error": { "code": "forbidden" } }),
            "providerStart" => json!(false),
            _ => Value::Null,
        });
    }

    let provider = window.state::<Provider>();
    let mut host = provider.host.subscribe();
    if host.borrow().is_none() {
        if matches!(operation, "providerCancel" | "providerRelease") {
            return Ok(Value::Null);
        }
        let _guard = provider.creating_host.lock().await;
        if window.app_handle().get_webview_window(LABEL).is_none() {
            open_host(window.app_handle()).map_err(error)?;
        }
    }
    let channel = tokio::time::timeout(Duration::from_secs(10), host.wait_for(Option::is_some))
        .await
        .map_err(|_| "Provider window did not start")?
        .map_err(error)?
        .clone()
        .ok_or("Provider is unavailable")?;
    let owner = window.label();
    if matches!(operation, "providerCancel" | "providerRelease") {
        channel
            .send(json!({ "operation": operation, "owner": owner, "args": args }))
            .map_err(error)?;
        return Ok(Value::Null);
    }
    let id = Uuid::new_v4();
    let (sender, receiver) = oneshot::channel();
    {
        let mut pending = provider.pending.lock().unwrap();
        if pending.len() >= 64 {
            return Err("Too many provider requests".into());
        }
        pending.insert(id, sender);
    }
    let result = match channel
        .send(json!({ "id": id.to_string(), "operation": operation, "owner": owner, "args": args }))
    {
        Ok(()) => tokio::time::timeout(Duration::from_secs(190), receiver)
            .await
            .ok()
            .and_then(Result::ok)
            .ok_or("Provider request did not complete".into()),
        Err(problem) => Err(error(problem)),
    };
    provider.pending.lock().unwrap().remove(&id);
    result
}

fn valid_id(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|id| id.len() == 36 && Uuid::parse_str(id).is_ok())
}

pub fn clear_owner(app: &AppHandle, label: &str) {
    let provider = app.state::<Provider>();
    if label == LABEL {
        provider.host.send_replace(None);
        provider.pending.lock().unwrap().clear();
    } else if let Some(host) = provider.host.borrow().as_ref() {
        let _ = host.send(json!({ "operation": "providerClearOwner", "owner": label, "args": [] }));
    }
}

fn saved_secrets(state: &Value) -> HashSet<&str> {
    state["profiles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|profile| profile["credentialEntry"]["encrypted"].as_str())
        .collect()
}

fn load_config(profile: &std::path::Path, path: &std::path::Path) -> Result<Value, String> {
    match File::open(path).or_else(|problem| {
        if problem.kind() == std::io::ErrorKind::NotFound {
            File::open(profile.join("NewWorld-ai-providers.json"))
        } else {
            Err(problem)
        }
    }) {
        Ok(file) => serde_json::from_reader(file).map_err(error),
        Err(problem) if problem.kind() == std::io::ErrorKind::NotFound => {
            Ok(json!({ "profiles": [], "routing": { "defaultProfileId": null, "byFeature": {} } }))
        }
        Err(problem) => Err(error(problem)),
    }
}

pub(crate) fn has_legacy_credentials(paths: &Paths) -> bool {
    let profile = &paths.native;
    let path = profile.join("NewWorld-tauri-ai-providers.json");
    load_config(profile, &path)
        .is_ok_and(|state| saved_secrets(&state).into_iter().any(vault::is_legacy))
}

#[cfg(any(windows, target_os = "macos"))]
pub(crate) fn recover_credentials<'a>(
    app: &AppHandle,
    recover: impl Fn(&str) -> Option<&'a str>,
) -> Result<(), String> {
    let provider = app.state::<Provider>();
    let _guard = provider.state_file.lock().unwrap();
    let paths = app.state::<Paths>();
    let profile = &paths.native;
    let path = profile.join("NewWorld-tauri-ai-providers.json");
    let mut state = load_config(profile, &path)?;
    let mut sealed = Vec::new();
    for profile in state["profiles"].as_array_mut().into_iter().flatten() {
        let Some(reference) = profile
            .get_mut("credentialEntry")
            .and_then(|entry| entry.get_mut("encrypted"))
        else {
            continue;
        };
        let Some(secret) = reference
            .as_str()
            .filter(|value| vault::is_legacy(value))
            .and_then(&recover)
        else {
            continue;
        };
        if let Ok(new_reference) = vault::save(secret) {
            *reference = json!(new_reference);
            sealed.push(new_reference);
        }
    }
    if !sealed.is_empty() {
        if let Err(problem) = write_json(&path, &state) {
            for reference in sealed {
                vault::remove(&reference);
            }
            return Err(problem);
        }
    }
    Ok(())
}

pub fn storage(window: &WebviewWindow, method: &str, arg: &Value) -> Result<Value, String> {
    let provider = window.state::<Provider>();
    let _guard = provider.state_file.lock().unwrap();
    let profile = &window.state::<Paths>().native;
    let path = profile.join("NewWorld-tauri-ai-providers.json");
    let load = || load_config(profile, &path);
    match method {
        "providerLoad" => load(),
        "providerSave" => {
            if !arg["profiles"].is_array() || !arg["routing"].is_object() {
                return Err("Invalid provider state".into());
            }
            let before = load()?;
            write_json(&path, arg)?;
            for secret in saved_secrets(&before).difference(&saved_secrets(arg)) {
                vault::remove(secret);
            }
            Ok(Value::Null)
        }
        "providerOpenSecret" => {
            let encrypted = arg.as_str().ok_or("Invalid credential reference")?;
            if !saved_secrets(&load()?).contains(encrypted) {
                return Err("Invalid credential reference".into());
            }
            serde_json::from_str(&vault::read(encrypted)?).map_err(error)
        }
        "providerSealSecret" if arg.is_object() => {
            vault::save(&arg.to_string()).map(|encrypted| json!(encrypted))
        }
        "providerRemoveSecret" => {
            if let Some(encrypted) = arg.as_str() {
                if !saved_secrets(&load()?).contains(encrypted) {
                    vault::remove(encrypted);
                }
            }
            Ok(Value::Null)
        }
        _ => Err("Invalid provider storage operation".into()),
    }
}
