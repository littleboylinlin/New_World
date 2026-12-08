use crate::error;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_http::reqwest::{redirect, Client, Url};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tokio::sync::Mutex;

const ENDPOINT: &str = "https://dl.writenewworld.com/tauri-update.json";
const MIRROR: &str = "https://dl.writenewworld.com";
const RELEASES: &str = "https://github.com/littleboylinlin/New_World/releases";
const RELEASE_LIST: &str =
    "https://api.github.com/repos/littleboylinlin/New_World/releases?per_page=30";
const MAX_PACKAGE: usize = 1024 * 1024 * 1024;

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

fn stable_version(version: &str) -> Option<[u64; 3]> {
    let mut parts = version.split('.');
    let mut result = [0; 3];
    for part in &mut result {
        let text = parts.next()?;
        *part = text.parse().ok()?;
        if part.to_string() != text {
            return None;
        }
    }
    parts.next().is_none().then_some(result)
}

fn source_urls(version: &str) -> Option<[String; 2]> {
    stable_version(version)?;
    let archive = archive_name(version)?;
    Some([
        format!("{MIRROR}/v{version}/{archive}"),
        format!("{RELEASES}/download/v{version}/{archive}"),
    ])
}

fn release_redirect(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && matches!(
            url.host_str(),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
        )
        && url.path().starts_with("/github-production-release-asset")
}

fn client() -> Result<Client, String> {
    Client::builder()
        .user_agent("New-World-Updater")
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(30))
        .redirect(redirect::Policy::custom(|attempt| {
            if attempt.previous().len() < 4
                && attempt.previous().first().is_some_and(|url| {
                    url.as_str().starts_with(
                        "https://github.com/littleboylinlin/New_World/releases/download/",
                    )
                })
                && release_redirect(attempt.url())
            {
                attempt.follow()
            } else {
                attempt.error("Unexpected release download redirect")
            }
        }))
        .build()
        .map_err(error)
}

async fn json_at(client: &Client, address: &str, limit: usize) -> Result<Value, String> {
    let mut response = client
        .get(address)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(error)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(error)? {
        if chunk.len() > limit - bytes.len() {
            return Err("Update metadata is too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(error)
}

fn github_manifest_address(list: &Value) -> Option<String> {
    list.as_array()?
        .iter()
        .filter_map(|release| {
            if release["draft"] != false || release["prerelease"] != false {
                return None;
            }
            let tag = release["tag_name"].as_str()?;
            let version = stable_version(tag.strip_prefix('v')?)?;
            let address = format!("{RELEASES}/download/{tag}/tauri-update.json");
            let published = release["assets"].as_array()?.iter().any(|asset| {
                asset["name"] == "tauri-update.json"
                    && asset["state"] == "uploaded"
                    && asset["browser_download_url"] == address
            });
            published.then_some((version, address))
        })
        .max_by_key(|(version, _)| *version)
        .map(|(_, address)| address)
}

fn read_update(updater: &Updater, manifest: Value) -> Result<Option<Update>, String> {
    let update = updater.restore_update(manifest).map_err(error)?;
    if let Some(update) = &update {
        let sources = source_urls(&update.version).ok_or("Invalid signed update version")?;
        if !sources
            .iter()
            .any(|url| url == update.download_url.as_str())
        {
            return Err("Invalid signed update URL".into());
        }
    }
    Ok(update)
}

async fn check(client: &Client, updater: &Updater) -> Result<Option<Update>, String> {
    let mirror = json_at(client, ENDPOINT, 128 * 1024)
        .await
        .and_then(|manifest| read_update(updater, manifest));
    if mirror.is_ok() {
        return mirror;
    }
    let releases = json_at(client, RELEASE_LIST, 16 * 1024 * 1024).await?;
    let address = github_manifest_address(&releases).ok_or("No published Tauri update manifest")?;
    let manifest = json_at(client, &address, 128 * 1024).await?;
    read_update(updater, manifest)
}

async fn download(
    client: &Client,
    update: &Update,
    url: &str,
    mut progress: impl FnMut(u64, u64, f64),
) -> Result<Vec<u8>, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(error)?;
    let total = response.content_length();
    if total.is_some_and(|size| size > MAX_PACKAGE as u64) {
        return Err("Update package is too large".into());
    }
    let start = Instant::now();
    let mut last = start;
    let mut bytes = Vec::new();
    if let Some(size) = total {
        progress(0, size, 0.0);
    }
    while let Some(chunk) = response.chunk().await.map_err(error)? {
        if chunk.len() > MAX_PACKAGE - bytes.len() {
            return Err("Update package is too large".into());
        }
        bytes.extend_from_slice(&chunk);
        if let Some(total) = total {
            let now = Instant::now();
            let received = bytes.len() as u64;
            if now.duration_since(last) >= Duration::from_millis(150) || received == total {
                last = now;
                progress(
                    received,
                    total,
                    received as f64 / start.elapsed().as_secs_f64().max(0.1),
                );
            }
        }
    }
    update.verify(&bytes).map_err(error)?;
    Ok(bytes)
}

pub async fn call(window: &WebviewWindow, method: &str, arg: &Value) -> Result<Value, String> {
    if !enabled(window.app_handle()) {
        return Err("Signed updates are not configured".into());
    }
    let state = window.state::<Updates>();
    let mut pending = state.0.lock().await;
    if method == "checkSignedUpdate" {
        *pending = None;
        let updater = window.updater_builder().build().map_err(error)?;
        let Some(update) = check(&client()?, &updater).await? else {
            return Ok(Value::Null);
        };
        let tag = format!("v{}", update.version);
        let offer = json!({
            "tag": tag,
            "notes": update.body.as_deref().unwrap_or("").chars().take(12_000).collect::<String>(),
            "url": format!("{RELEASES}/tag/{tag}"),
        });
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
            job.bytes = None;
            let [mirror, github] =
                source_urls(&job.update.version).ok_or("Invalid signed update version")?;
            let client = client()?;
            let report = |received, total, speed| {
                let _ = window.emit_to("main", "new-world:update-progress", json!({
                    "tag": job.tag, "received": received, "total": total, "bytesPerSecond": speed,
                }));
            };
            let bytes = match download(&client, &job.update, &mirror, report).await {
                Ok(bytes) => bytes,
                Err(_) => download(&client, &job.update, &github, report).await?,
            };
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
