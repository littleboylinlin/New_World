#[cfg(target_os = "macos")]
pub mod macos;
mod transfer;
#[cfg(windows)]
pub mod windows;

use crate::{error, Paths};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_http::reqwest::{redirect, Client, Url};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tokio::sync::Mutex;

const ENDPOINT: &str = "https://dl.writenewworld.com/tauri-update.json";
const MIRROR: &str = "https://dl.writenewworld.com";
const RELEASES: &str = "https://github.com/littleboylinlin/New_World/releases";
const RELEASE_LIST: &str =
    "https://api.github.com/repos/littleboylinlin/New_World/releases?per_page=30";

#[derive(Default)]
pub struct Updates(Mutex<Option<Pending>>);

struct Pending {
    update: Update,
    tag: String,
    path: Option<PathBuf>,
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

fn clean_old_downloads(root: &Path, version: &str) {
    let Some(current) = stable_version(version) else {
        return;
    };
    for entry in fs::read_dir(root).into_iter().flatten().flatten() {
        let tag = entry.file_name();
        let number = tag
            .to_str()
            .and_then(|tag| tag.strip_prefix('v'))
            .and_then(stable_version);
        if number.is_some_and(|number| number <= current)
            && entry.file_type().is_ok_and(|kind| kind.is_dir())
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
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

pub fn consume_restarted(app_data: &Path) -> bool {
    let marker = app_data.join("NewWorld-updates").join("tauri").join("restarting.json");
    if !marker.is_file() {
        return false;
    }
    let _ = fs::remove_file(&marker);
    true
}

pub async fn call(window: &WebviewWindow, method: &str, arg: &Value) -> Result<Value, String> {
    if !enabled(window.app_handle()) {
        return Err("Signed updates are not configured".into());
    }
    let state = window.state::<Updates>();
    let mut pending = state.0.lock().await;
    let cache = window
        .state::<Paths>()
        .app_data
        .join("NewWorld-updates")
        .join("tauri");
    if method == "checkSignedUpdate" {
        *pending = None;
        clean_old_downloads(
            &cache,
            &window.app_handle().package_info().version.to_string(),
        );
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
            path: None,
        });
        return Ok(offer);
    }

    let job = pending
        .as_mut()
        .filter(|job| arg.as_str() == Some(&job.tag))
        .ok_or("Check for this version before updating")?;
    match method {
        "downloadSignedUpdate" => {
            job.path = None;
            let sources =
                source_urls(&job.update.version).ok_or("Invalid signed update version")?;
            let directory = cache.join(&job.tag);
            let client = client()?;
            let report = |received, total, speed| {
                let _ = window.emit_to("main", "new-world:update-progress", json!({
                    "tag": job.tag, "received": received, "total": total, "bytesPerSecond": speed,
                }));
            };
            job.path =
                Some(transfer::download(&client, &job.update, sources, &directory, report).await?);
        }
        "installSignedUpdate" => {
            let path = job
                .path
                .take()
                .ok_or("Download and verify the update before installing")?;
            let update = job.update.clone();
            #[cfg(windows)]
            let restart_marker = cache.join("restarting.json");
            tauri::async_runtime::spawn_blocking(move || {
                let package = transfer::read_package(&path)?;
                #[cfg(target_os = "macos")]
                {
                    update.verify(&package).map_err(error)?;
                    macos::prepare(&update.version, &package)
                }
                #[cfg(not(target_os = "macos"))]
                {
                    #[cfg(windows)]
                    {
                        update.verify(&package).map_err(error)?;
                        let _ = crate::write_json(&restart_marker, &json!({ "to": update.version }));
                    }
                    let result = update.install(package).map_err(error);
                    #[cfg(windows)]
                    if result.is_err() {
                        let _ = fs::remove_file(&restart_marker);
                    }
                    result
                }
            })
            .await
            .map_err(error)??;
            #[cfg(target_os = "macos")]
            window.app_handle().exit(0);
            #[cfg(not(target_os = "macos"))]
            window.app_handle().request_restart();
        }
        _ => return Err("Invalid update request".into()),
    }
    Ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consumes_update_restart_marker_once() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!consume_restarted(dir.path()));
        let marker = dir.path().join("NewWorld-updates/tauri/restarting.json");
        crate::write_json(&marker, &json!({ "to": "0.33.1" })).unwrap();
        assert!(consume_restarted(dir.path()));
        assert!(!consume_restarted(dir.path()));
    }
}
