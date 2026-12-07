use crate::error;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

const ENDPOINT: &str = "https://dl.writenewworld.com/tauri-update.json";
const RELEASES: &str = "https://github.com/littleboylinlin/New_World/releases";

#[derive(Default)]
pub struct Updates(Mutex<Option<Pending>>);

struct Pending {
    update: Update,
    tag: String,
    bytes: Option<Vec<u8>>,
}

pub fn enabled(app: &AppHandle) -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
        && !cfg!(debug_assertions)
        && app.config().plugins.0.get("updater").is_some_and(|config| {
            config["pubkey"].as_str().is_some_and(|key| !key.is_empty())
                && config["endpoints"] == json!([ENDPOINT])
                && config["requireSignedVersion"] == true
        })
}

fn archive_name(version: &str) -> Option<String> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Some(format!("New-World-Tauri-{version}-windows-x64-setup.exe")),
        ("macos", "x86_64") => Some(format!("New-World-Tauri-{version}-macos-x64.app.tar.gz")),
        ("macos", "aarch64") => Some(format!("New-World-Tauri-{version}-macos-arm64.app.tar.gz")),
        _ => None,
    }
}

pub async fn call(window: &WebviewWindow, method: &str, arg: &Value) -> Result<Value, String> {
    if !enabled(window.app_handle()) {
        return Err("Signed updates are not configured".into());
    }
    let state = window.state::<Updates>();
    let mut pending = state.0.lock().await;
    if method == "checkSignedUpdate" {
        *pending = None;
        let updater = window
            .updater_builder()
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(error)?;
        let Some(mut update) = updater.check().await.map_err(error)? else {
            return Ok(Value::Null);
        };
        let version = &update.version;
        let tag = format!("v{version}");
        let archive = archive_name(version).ok_or("Updates are unavailable for this platform")?;
        if version.split('.').count() != 3
            || !version
                .split('.')
                .all(|part| !part.is_empty() && part.bytes().all(|ch| ch.is_ascii_digit()))
            || update.download_url.as_str() != format!("{RELEASES}/download/{tag}/{archive}")
        {
            return Err("Invalid signed update URL or version".into());
        }
        let offer = json!({
            "tag": tag,
            "notes": update.body.as_deref().unwrap_or("").chars().take(12_000).collect::<String>(),
            "url": format!("{RELEASES}/tag/{tag}"),
        });
        update.timeout = Some(Duration::from_secs(180));
        *pending = Some(Pending {
            update,
            tag,
            bytes: None,
        });
        return Ok(offer);
    }

    let job = pending
        .as_mut()
        .filter(|job| arg.as_str() == Some(&job.tag))
        .ok_or("Check for this version before updating")?;
    match method {
        "downloadSignedUpdate" => {
            let start = Instant::now();
            let mut received = 0;
            let mut last = start;
            job.bytes = None;
            let bytes = job.update.download(|size, total| {
                received += size as u64;
                if let Some(total) = total {
                    let now = Instant::now();
                    if now.duration_since(last) >= Duration::from_millis(150) || received == total {
                        last = now;
                        let speed = received as f64 / start.elapsed().as_secs_f64().max(0.1);
                        let _ = window.emit_to("main", "new-world:update-progress", json!({
                            "tag": job.tag, "received": received, "total": total, "bytesPerSecond": speed,
                        }));
                    }
                }
            }, || {}).await.map_err(error)?;
            job.bytes = Some(bytes);
        }
        "installSignedUpdate" => {
            let bytes = job
                .bytes
                .take()
                .ok_or("Download and verify the update before installing")?;
            let update = job.update.clone();
            tauri::async_runtime::spawn_blocking(move || update.install(bytes))
                .await
                .map_err(error)?
                .map_err(error)?;
            window.app_handle().request_restart();
        }
        _ => return Err("Invalid update request".into()),
    }
    Ok(json!({ "ok": true }))
}
