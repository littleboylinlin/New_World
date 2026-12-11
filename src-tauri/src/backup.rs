use crate::{
    error,
    files::{Transfers, WriteKind},
    language::Languages,
    load_json, vault, write_json, Paths,
};
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const LIMIT: u64 = 2 * 1024 * 1024 * 1024;
const DAY: u64 = 24 * 60 * 60 * 1000;
const KINDS: [&str; 2] = ["auto-backup", "before-restore"];
static NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^New-World-(auto-backup|backup|before-restore)-\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])-(?:[01]\d|2[0-3])[0-5]\d[0-5]\d\.zip$").expect("valid backup filename pattern")
});

#[derive(Default)]
pub struct Backups(Mutex<()>);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn default_folder() -> Result<PathBuf, String> {
    dirs::document_dir()
        .or_else(|| dirs::home_dir().map(|home| home.join("Documents")))
        .map(|path| path.join("New World Backups"))
        .ok_or("Documents directory is unavailable".into())
}

fn path(app: &AppHandle) -> PathBuf {
    app.state::<Paths>().app_data.join("NewWorld-backup.json")
}

fn password_file(app: &AppHandle) -> PathBuf {
    app.state::<Paths>()
        .app_data
        .join("NewWorld-tauri-backup-key.json")
}

fn active_password(app: &AppHandle, config: &Value) -> Option<String> {
    let saved = load_json(&password_file(app));
    if let Some(password) = saved.get("password") {
        return password.as_str().map(str::to_owned);
    }
    if config["encrypt"] == true {
        return config["password"].as_str().map(str::to_owned);
    }
    None
}

pub(crate) fn has_legacy_password(app: &AppHandle) -> bool {
    active_password(app, &config(app))
        .as_deref()
        .is_some_and(vault::is_legacy)
}

#[cfg(any(windows, target_os = "macos"))]
pub(crate) fn recover_credentials<'a>(
    app: &AppHandle,
    recover: impl Fn(&str) -> Option<&'a str>,
) -> Result<(), String> {
    let backups = app.state::<Backups>();
    let _guard = crate::lock(&backups.0);
    let file = password_file(app);
    if file.exists() {
        return Ok(());
    }
    let password = active_password(app, &config(app));
    let Some(secret) = password
        .as_deref()
        .filter(|value| vault::is_legacy(value))
        .and_then(recover)
    else {
        return Ok(());
    };
    let reference = vault::save(secret)?;
    if let Err(problem) = write_json(&file, &json!({ "password": reference })) {
        vault::remove(&reference);
        return Err(problem);
    }
    Ok(())
}

fn folder(config: &Value) -> Result<PathBuf, String> {
    match config["folder"].as_str() {
        Some(folder) => Ok(PathBuf::from(folder)),
        None => default_folder(),
    }
}

fn valid_limit(value: &Value) -> bool {
    value.is_null() || matches!(value.as_u64(), Some(5 | 10 | 20))
}

fn config(app: &AppHandle) -> Value {
    let saved = load_json(&path(app));
    let mut retention = json!({});
    for kind in KINDS {
        let setting = saved["retention"].get(kind);
        retention[kind] = setting
            .filter(|limit| valid_limit(limit))
            .cloned()
            .unwrap_or(json!(10));
    }
    let frequency = saved["frequency"]
        .as_str()
        .filter(|value| matches!(*value, "off" | "daily" | "weekly"))
        .unwrap_or("daily");
    let folder = saved["folder"]
        .as_str()
        .filter(|path| Path::new(path).is_absolute());
    let password = saved["password"].as_str();
    json!({
        "frequency": frequency, "folder": folder, "password": password,
        "encrypt": saved["encrypt"] == true && password.is_some(),
        "lastAutomatic": saved["lastAutomatic"].as_u64(), "retention": retention,
    })
}

fn kind(name: &str) -> Option<&str> {
    NAME.captures(name)
        .and_then(|capture| capture.get(1))
        .map(|capture| capture.as_str())
}

fn excess(folder: &Path, requested: &str, limit: &Value) -> Result<Vec<String>, String> {
    let Some(limit) = limit.as_u64() else {
        return Ok(Vec::new());
    };
    let files = match fs::read_dir(folder) {
        Ok(files) => files,
        Err(problem) if problem.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(problem) => return Err(error(problem)),
    };
    let mut names = Vec::new();
    for entry in files {
        let entry = entry.map_err(error)?;
        if entry.file_type().map_err(error)?.is_file() {
            if let Ok(name) = entry.file_name().into_string() {
                if kind(&name) == Some(requested) {
                    names.push(name);
                }
            }
        }
    }
    names.sort_unstable();
    names.truncate(names.len().saturating_sub(limit as usize));
    Ok(names)
}

fn file_identity(metadata: &Metadata) -> Value {
    #[cfg(unix)]
    let file = {
        use std::os::unix::fs::MetadataExt;
        json!([
            metadata.dev(),
            metadata.ino(),
            metadata.ctime(),
            metadata.ctime_nsec()
        ])
    };
    #[cfg(not(unix))]
    let file = metadata
        .created()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|time| json!(time.as_nanos().to_string()));
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|time| time.as_nanos().to_string());
    json!([file, modified, metadata.len()])
}

fn stamp(path: &Path) -> Result<Value, String> {
    let metadata = fs::symlink_metadata(path).map_err(error)?;
    if !metadata.is_file() {
        return Err("The backup file changed".into());
    }
    Ok(file_identity(&metadata))
}

struct Plan {
    entries: Vec<(String, Value)>,
    token: String,
}

impl Plan {
    fn new(folder: &Path, kind: &str, limit: &Value) -> Result<Self, String> {
        let entries = excess(folder, kind, limit)?
            .into_iter()
            .map(|name| {
                let identity = stamp(&folder.join(&name))?;
                Ok((name, identity))
            })
            .collect::<Result<Vec<_>, String>>()?;
        let identity = serde_json::to_vec(&json!([folder, kind, limit, entries])).map_err(error)?;
        let token = format!("{:x}", Sha256::digest(identity));
        Ok(Self { entries, token })
    }

    fn prune(self, folder: &Path) -> Result<(), String> {
        for (name, identity) in &self.entries {
            if stamp(&folder.join(name))? != *identity {
                return Err("The backup list changed".into());
            }
        }
        for (name, _) in self.entries {
            fs::remove_file(folder.join(name)).map_err(error)?;
        }
        Ok(())
    }
}

fn public(app: &AppHandle, config: &Value) -> Result<Value, String> {
    let folder = folder(config)?;
    let frequency = config["frequency"].as_str().unwrap_or("daily");
    let interval = if frequency == "weekly" { 7 * DAY } else { DAY };
    let last = config["lastAutomatic"].as_u64();
    let due = frequency != "off" && last.is_none_or(|last| now().saturating_sub(last) >= interval);
    let mut count = json!({});
    for kind in KINDS {
        count[kind] = json!(excess(&folder, kind, &config["retention"][kind])
            .unwrap_or_default()
            .len());
    }
    Ok(json!({
        "frequency": frequency, "folder": folder, "defaultFolder": default_folder()?,
        "custom": config["folder"].is_string(), "encrypt": active_password(app, config).is_some(),
        "lastAutomatic": last, "retention": config["retention"], "excess": count,
        "due": due, "canEncrypt": vault::available()
    }))
}

pub fn show_folder(app: &AppHandle) -> Result<(), String> {
    let folder = folder(&config(app))?;
    fs::create_dir_all(&folder).map_err(error)?;
    app.opener()
        .open_path(folder.to_string_lossy(), None::<&str>)
        .map_err(error)
}

pub fn call(window: &WebviewWindow, method: &str, args: &[Value]) -> Result<Value, String> {
    let app = window.app_handle();
    let lang = app.state::<Languages>();
    let transfers = app.state::<Transfers>();
    let backups = app.state::<Backups>();
    let first = args.first().unwrap_or(&Value::Null);
    if matches!(method, "chooseBackupFolder" | "openBackup") {
        let mut dialog = window.dialog().file().set_parent(window);
        let directory = folder(&config(app))?;
        if directory.is_dir() {
            dialog = dialog.set_directory(directory);
        }
        let choose = method == "chooseBackupFolder";
        let picked = if choose {
            dialog
                .set_title(lang.message("backup.chooseFolderTitle"))
                .blocking_pick_folder()
        } else {
            dialog
                .set_title(lang.message("backup.openTitle"))
                .add_filter(lang.message("backup.files"), &["zip"])
                .blocking_pick_file()
        };
        let Some(picked) = picked else {
            return Ok(Value::Null);
        };
        let selected = picked.into_path().map_err(error)?;
        if !choose {
            return transfers.read(window.label(), &selected, LIMIT);
        }
        let _guard = crate::lock(&backups.0);
        let mut config = config(app);
        config["folder"] = json!(selected);
        write_json(&path(app), &config)?;
        return public(app, &config);
    }

    let _guard = crate::lock(&backups.0);
    let mut config = config(app);
    let folder = folder(&config)?;
    match method {
        "getBackupState" => return public(app, &config),
        "resetBackupFolder" => config["folder"] = Value::Null,
        "setBackupFrequency" => {
            if !matches!(first.as_str(), Some("off" | "daily" | "weekly")) {
                return Err("Invalid backup frequency".into());
            }
            config["frequency"] = first.clone();
        }
        "planBackupRetention" | "applyBackupRetention" => {
            let kind = first
                .as_str()
                .filter(|value| KINDS.contains(value))
                .ok_or("Invalid backup type")?;
            let limit = args
                .get(1)
                .filter(|value| valid_limit(value))
                .ok_or("Invalid retention limit")?;
            let plan = Plan::new(&folder, kind, limit)?;
            if method == "planBackupRetention" {
                return Ok(
                    json!({ "files": plan.entries.iter().map(|(name, _)| name).collect::<Vec<_>>(), "token": plan.token }),
                );
            }
            if args.get(2).and_then(Value::as_str) != Some(&plan.token)
                || plan.prune(&folder).is_err()
            {
                return Err(lang.message("backup.retentionChanged"));
            }
            config["retention"][kind] = limit.clone();
        }
        "setBackupPassword" => {
            let file = password_file(app);
            let old_key = load_json(&file);
            let previous = old_key["password"].as_str();
            let replacement = if first.is_null() {
                None
            } else {
                let password = first
                    .as_str()
                    .filter(|value| !value.is_empty() && value.encode_utf16().count() <= 256)
                    .ok_or("Invalid backup password")?;
                Some(
                    vault::save(password)
                        .map_err(|_| lang.message("backup.keychainUnavailable"))?,
                )
            };
            if let Err(problem) = write_json(&file, &json!({ "password": replacement })) {
                if let Some(password) = replacement {
                    vault::remove(&password);
                }
                return Err(problem);
            }
            if let Some(password) = previous {
                vault::remove(password);
            }
            return public(app, &config);
        }
        "getBackupPassword" => {
            let Some(password) = active_password(app, &config) else {
                return Ok(Value::Null);
            };
            return vault::read(&password)
                .map(|password| json!(password))
                .map_err(|_| lang.message("backup.passwordMissing"));
        }
        "saveBackup" => {
            let name = first
                .as_str()
                .filter(|name| kind(name).is_some())
                .ok_or("Invalid backup name")?;
            let size = args
                .get(1)
                .and_then(Value::as_u64)
                .filter(|size| *size > 0 && *size <= LIMIT)
                .ok_or("Invalid backup size")?;
            fs::create_dir_all(&folder).map_err(error)?;
            return transfers.write(
                window.label(),
                folder.join(name),
                size,
                LIMIT,
                WriteKind::Backup,
            );
        }
        "finishBackup" => {
            let mut trim = None;
            let destination =
                transfers.finish(window.label(), first, WriteKind::Backup, |destination| {
                    if destination.parent() != Some(folder.as_path()) {
                        return Err("Backup folder changed".into());
                    }
                    let kind = destination
                        .file_name()
                        .and_then(|name| name.to_str())
                        .and_then(kind)
                        .ok_or("Invalid backup name")?;
                    let limit = &config["retention"][kind];
                    if !limit.is_null() && excess(&folder, kind, limit)?.is_empty() {
                        trim = Some(kind.to_owned());
                    }
                    Ok(())
                })?;
            if let Some(kind) = trim {
                if let Ok(plan) = Plan::new(&folder, &kind, &config["retention"][kind.as_str()]) {
                    let _ = plan.prune(&folder);
                }
            }
            if destination
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(kind)
                == Some("auto-backup")
            {
                config["lastAutomatic"] = json!(now());
                write_json(&path(app), &config)?;
            }
            return Ok(json!({ "path": destination, "state": public(app, &config)? }));
        }
        "showBackupFolder" => {
            show_folder(app)?;
            return Ok(Value::Null);
        }
        _ => return Err("Invalid backup request".into()),
    }
    write_json(&path(app), &config)?;
    public(app, &config)
}
