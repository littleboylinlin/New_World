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
pub struct Backups {
    // Only file identities, never passwords, contents or paths. A restore may
    // fail after the safety copy was written, so keep inputs until exit.
    restore_inputs: Mutex<Vec<Value>>,
}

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

// Remember that an independent settings file has existed. This marker contains
// no data. The shared backup plan uses the same marker in the Electron shell.
fn remember_settings(path: &Path) -> Result<(), String> {
    let marker = path.with_extension("json.seen");
    if fs::symlink_metadata(&marker).is_ok() {
        return Ok(());
    }
    match fs::File::create_new(marker) {
        Ok(file) => file.sync_all().map_err(error),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(error(e)),
    }
}

fn write_plan(app: &AppHandle, config: &Value) -> Result<(), String> {
    let file = path(app);
    write_json(&file, config)?;
    remember_settings(&file)
}

// Malformed, unreadable or vanished settings must never enable daily plaintext
// writes, reset a retention limit or turn off encryption.
fn read_settings(path: &Path, key_file: bool) -> Result<Value, ()> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(problem)
            if problem.kind() == std::io::ErrorKind::NotFound
                && [path, &path.with_extension("json.seen")]
                    .iter()
                    .all(|file| {
                        fs::symlink_metadata(file)
                            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
                    }) =>
        {
            return Ok(Value::Null)
        }
        Err(_) => return Err(()),
    };
    let saved = parse_settings(&bytes, key_file)?;
    remember_settings(path).map_err(|_| ())?;
    Ok(saved)
}

fn parse_settings(bytes: &[u8], key_file: bool) -> Result<Value, ()> {
    let saved: Value = serde_json::from_slice(bytes).map_err(|_| ())?;
    let object = saved.as_object().ok_or(())?;
    let password = saved["password"].as_str().is_some_and(|s| !s.is_empty());
    if key_file {
        return if password || object.get("password").is_some_and(Value::is_null) {
            Ok(saved)
        } else {
            Err(())
        };
    }
    if object.get("encrypt").is_some_and(|v| !v.is_boolean())
        || if saved["encrypt"] == true {
            !password
        } else {
            !saved["password"].is_null()
        }
    {
        return Err(());
    }
    if object
        .get("frequency")
        .is_some_and(|v| !matches!(v.as_str(), Some("off" | "daily" | "weekly")))
        || (!saved["folder"].is_null()
            && !saved["folder"]
                .as_str()
                .is_some_and(|s| Path::new(s).is_absolute()))
    {
        return Err(());
    }
    if let Some(limits) = object.get("retention") {
        if !limits.is_object()
            || KINDS
                .iter()
                .any(|kind| limits.get(*kind).is_some_and(|v| !valid_limit(v)))
        {
            return Err(());
        }
    }
    Ok(saved)
}

fn active_password(app: &AppHandle, config: &Value) -> Result<Option<String>, String> {
    let saved = read_settings(&password_file(app), true).map_err(|_| {
        app.state::<Languages>()
            .message("backup.settingsUnreadable")
    })?;
    if let Some(password) = saved.get("password") {
        return Ok(password.as_str().map(str::to_owned));
    }
    if config["encrypt"] == true {
        return Ok(config["password"].as_str().map(str::to_owned));
    }
    Ok(None)
}

pub(crate) fn has_legacy_password(app: &AppHandle) -> bool {
    config(app)
        .and_then(|c| active_password(app, &c))
        .ok()
        .flatten()
        .as_deref()
        .is_some_and(vault::is_legacy)
}

#[cfg(any(windows, target_os = "macos"))]
pub(crate) fn recover_credentials<'a>(
    app: &AppHandle,
    recover: impl Fn(&str) -> Option<&'a str>,
) -> Result<(), String> {
    let backups = app.state::<Backups>();
    let _guard = crate::lock(&backups.restore_inputs);
    let file = password_file(app);
    if file.exists() {
        return Ok(());
    }
    let password = active_password(app, &config(app)?)?;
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
    remember_settings(&file)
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

fn config(app: &AppHandle) -> Result<Value, String> {
    let saved = read_settings(&path(app), false).map_err(|_| {
        app.state::<Languages>()
            .message("backup.settingsUnreadable")
    })?;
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
    Ok(json!({
        "frequency": frequency, "folder": folder, "password": password,
        "encrypt": saved["encrypt"] == true && password.is_some(),
        "lastAutomatic": saved["lastAutomatic"].as_u64(), "retention": retention,
    }))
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
    let mut names = backup_names(folder, requested)?;
    names.truncate(names.len().saturating_sub(limit as usize));
    Ok(names)
}

fn backup_names(folder: &Path, requested: &str) -> Result<Vec<String>, String> {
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
    retained: Vec<(String, Value)>,
    token: String,
}

impl Plan {
    fn new(folder: &Path, kind: &str, limit: &Value) -> Result<Self, String> {
        let names = if limit.is_null() {
            Vec::new()
        } else {
            backup_names(folder, kind)?
        };
        let mut entries = names
            .into_iter()
            .map(|name| {
                let identity = stamp(&folder.join(&name))?;
                Ok((name, identity))
            })
            .collect::<Result<Vec<_>, String>>()?;
        let identity = serde_json::to_vec(&json!([folder, kind, limit, entries])).map_err(error)?;
        let token = format!("{:x}", Sha256::digest(identity));
        // Confirm the retained copies too. Their replacement can otherwise
        // make a previously approved deletion remove the last good archive.
        let cutoff = entries
            .len()
            .saturating_sub(limit.as_u64().unwrap_or(0) as usize);
        let retained = entries.split_off(cutoff);
        Ok(Self {
            entries,
            retained,
            token,
        })
    }

    fn prune(self, folder: &Path) -> Result<(), String> {
        for (name, identity) in &self.entries {
            if stamp(&folder.join(name))? != *identity {
                return Err("The backup list changed".into());
            }
        }
        for (name, identity) in self.entries {
            for (kept, expected) in &self.retained {
                if stamp(&folder.join(kept))? != *expected {
                    return Err("The backup list changed".into());
                }
            }
            let path = folder.join(name);
            if stamp(&path)? != identity {
                return Err("The backup list changed".into());
            }
            fs::remove_file(path).map_err(error)?;
        }
        Ok(())
    }
}

type Receipt = (String, Value, String);

fn matches_receipt(folder: &Path, (name, identity, hash): &Receipt) -> Result<bool, String> {
    use std::io::Read;
    let path = folder.join(name);
    if stamp(&path)? != *identity {
        return Ok(false);
    }
    let file = fs::File::open(&path).map_err(error)?;
    let metadata = file.metadata().map_err(error)?;
    if !metadata.is_file()
        || file_identity(&metadata) != *identity
        || !(1..=LIMIT).contains(&metadata.len())
    {
        return Ok(false);
    }
    let mut digest = Sha256::new();
    let size = std::io::copy(&mut file.take(metadata.len() + 1), &mut digest).map_err(error)?;
    Ok(size == metadata.len()
        && format!("{:x}", digest.finalize()) == *hash
        && stamp(&path)? == *identity)
}

// A ZIP filename alone says nothing about ownership or readability. Only receipts for the
// current profile and unchanged files may participate in unattended rotation. Losing this
// journal, moving folders or inheriting old copies always falls back to explicit review.
fn record_checked_backup(
    journal: &Path,
    folder: &Path,
    name: &str,
    limit: &Value,
    digest: String,
    restore_inputs: &[Value],
) -> Result<(), String> {
    let Some(category) = kind(name).filter(|k| KINDS.contains(k)) else {
        return Ok(());
    };
    let mut receipts = load_json(journal);
    if receipts["folder"] != json!(folder) || !receipts.is_object() {
        receipts = json!({ "folder": folder });
    }
    let mut known: Vec<Receipt> = receipts[category]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let file = entry.get(0)?.as_str()?;
            if file == name || kind(file) != Some(category) {
                return None;
            }
            let hash = entry.get(2)?.as_str()?;
            if hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
                return None;
            }
            let identity = stamp(&folder.join(file)).ok()?;
            (identity == entry[1]).then(|| (file.to_owned(), identity, hash.to_owned()))
        })
        .collect();
    let identity = stamp(&folder.join(name))?;
    known.push((name.to_owned(), identity.clone(), digest));
    if known.len() > 21 {
        known.drain(..known.len() - 21);
    }
    receipts[category] = json!(&known);
    write_json(journal, &receipts)?;
    if limit.is_null() || !valid_limit(limit) {
        return Ok(());
    }
    let plan = Plan::new(folder, category, limit)?;
    if let [(oldest, _)] = plan.entries.as_slice() {
        // Keep the new package AND an earlier readable copy. A clock reversal may put
        // the new file at the front. Never delete it, or an old, unreviewed excess.
        let candidate = known
            .iter()
            .find(|(file, id, _)| file == oldest && *id == plan.entries[0].1);
        let retained = known
            .iter()
            .rev()
            .find(|(file, _, _)| file != oldest && file != name);
        if let (Some(candidate), Some(retained)) = (candidate, retained) {
            // Hash at most two old files. A changed or unreadable copy disables
            // rotation even on volumes that preserve size and timestamps.
            if oldest.as_str() < name
                && !restore_inputs.contains(&candidate.1)
                && matches_receipt(folder, retained)?
                && matches_receipt(folder, candidate)?
                && stamp(&folder.join(&retained.0))? == retained.1
                && stamp(&folder.join(name))? == identity
            {
                plan.prune(folder)?;
            }
        }
    }
    Ok(())
}

// Bind a checked transfer to the settings in force when packing started.
// Compare only a sealed reference, never send the reference to the page.
fn write_token(folder: &Path, config: &Value, credential: Option<&str>) -> Result<String, String> {
    let state = serde_json::to_vec(&(folder, config, credential)).map_err(error)?;
    Ok(format!("{:x}", Sha256::digest(state)))
}

fn public(app: &AppHandle, config: &Value) -> Result<Value, String> {
    let folder = folder(config)?;
    let credential = active_password(app, config)?;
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
        "custom": config["folder"].is_string(), "encrypt": credential.is_some(),
        "writeToken": write_token(&folder, config, credential.as_deref())?,
        "lastAutomatic": last, "retention": config["retention"], "excess": count,
        "due": due, "canEncrypt": vault::available()
    }))
}

pub fn show_folder(app: &AppHandle) -> Result<(), String> {
    let folder = folder(&config(app)?)?;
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
        let directory = folder(&config(app)?)?;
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
            let mut inputs = crate::lock(&backups.restore_inputs);
            // Follow a selected alias, just as opening the file will.
            let identity = file_identity(&fs::metadata(&selected).map_err(error)?);
            if !inputs.contains(&identity) {
                inputs.push(identity);
            }
            drop(inputs);
            return transfers.read(window.label(), &selected, LIMIT);
        }
        let _guard = crate::lock(&backups.restore_inputs);
        let mut config = config(app)?;
        active_password(app, &config)?;
        config["folder"] = json!(selected);
        write_plan(app, &config)?;
        return public(app, &config);
    }

    let restore_inputs = crate::lock(&backups.restore_inputs);
    let mut config = config(app)?;
    let credential = active_password(app, &config)?;
    let folder = folder(&config)?;
    // Check both boundaries. The file transfer yields to the UI between
    // chunks and an earlier check cannot authorize a later configuration.
    if matches!(method, "saveBackup" | "finishBackup") {
        let flag = if method == "saveBackup" { 2 } else { 1 };
        if args.get(flag).and_then(Value::as_bool) == Some(true)
            && args.get(flag + 1).and_then(Value::as_str)
                != Some(&write_token(&folder, &config, credential.as_deref())?)
        {
            return Err(lang.message("backup.destinationChanged"));
        }
    }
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
            let Some(password) = active_password(app, &config)? else {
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
            let (destination, digest) = transfers.finish_checked(
                window.label(),
                first,
                WriteKind::Backup,
                |destination| {
                    if destination.parent() != Some(folder.as_path()) {
                        return Err("Backup folder changed".into());
                    }
                    destination
                        .file_name()
                        .and_then(|name| name.to_str())
                        .and_then(kind)
                        .ok_or("Invalid backup name")?;
                    Ok(())
                },
            )?;
            let name = destination
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("Invalid backup name")?;
            let category = kind(name).ok_or("Invalid backup name")?;
            // Legacy/raw IPC transfers can save a file, but cannot mark an automatic run
            // successful or trigger deletion. Only the full reader in the app sets this flag.
            // A checked but empty before-restore snapshot still needs write-token
            // validation. It neither prunes nor counts as retained evidence.
            if args.get(1).and_then(Value::as_bool) == Some(true)
                && args.get(3).and_then(Value::as_bool) != Some(false)
            {
                if category == "auto-backup" {
                    config["lastAutomatic"] = json!(now());
                    write_plan(app, &config)?;
                }
                let journal = app
                    .state::<Paths>()
                    .app_data
                    .join("NewWorld-tauri-backup-receipts.json");
                let _ = record_checked_backup(
                    &journal,
                    &folder,
                    name,
                    &config["retention"][category],
                    digest,
                    &restore_inputs,
                );
            }
            return Ok(json!({ "path": destination, "state": public(app, &config)? }));
        }
        "showBackupFolder" => {
            show_folder(app)?;
            return Ok(Value::Null);
        }
        _ => return Err("Invalid backup request".into()),
    }
    write_plan(app, &config)?;
    public(app, &config)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filename(day: u8) -> String {
        format!("New-World-auto-backup-2026-12-{day:02}-091500.zip")
    }

    #[test]
    fn invalid_backup_settings_do_not_fall_back_to_plaintext() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("settings.json");
        assert_eq!(read_settings(&file, false), Ok(Value::Null));
        assert_eq!(read_settings(&file, true), Ok(Value::Null));
        for (json, key) in [
            ("{", false),
            ("{", true),
            ("[]", true),
            ("null", false),
            (r#"{"frequency":"sometimes"}"#, false),
            (r#"{"encrypt":true}"#, false),
            (r#"{"encrypt":false,"password":"sealed"}"#, false),
            (r#"{"encrypt":"true"}"#, false),
            (r#"{"folder":1}"#, false),
            ("{}", true),
            (r#"{"password":false}"#, true),
            (r#"{"password":""}"#, true),
            (r#"{"retention":{"auto-backup":2}}"#, false),
        ] {
            fs::write(&file, json).unwrap();
            assert!(read_settings(&file, key).is_err(), "{json}");
            assert_eq!(fs::read_to_string(&file).unwrap(), json);
        }
        for (v, key) in [
            (json!({"frequency":"off"}), false),
            (json!({"password":null}), true),
            (json!({"password":"ref"}), true),
            (json!({"encrypt":true,"password":"sealed"}), false),
        ] {
            fs::write(&file, v.to_string()).unwrap();
            assert_eq!(read_settings(&file, key), Ok(v));
        }
    }

    #[test]
    fn missing_settings_after_use_never_reenable_plaintext() {
        for (saved, key) in [
            (json!({"frequency":"off"}), false),
            (json!({"encrypt":true,"password":"sealed"}), false),
            (json!({"password":"reference"}), true),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let file = tmp.path().join("settings.json");
            assert_eq!(read_settings(&file, key), Ok(Value::Null));
            fs::write(&file, saved.to_string()).unwrap();
            assert_eq!(read_settings(&file, key), Ok(saved.clone()));
            fs::remove_file(&file).unwrap();
            assert!(read_settings(&file, key).is_err());
            fs::write(&file, saved.to_string()).unwrap();
            assert_eq!(read_settings(&file, key), Ok(saved));
        }
    }

    #[test]
    fn changed_retained_copies_invalidate_cleanup_even_if_deletion_names_are_identical() {
        let sandbox = tempfile::tempdir().unwrap();
        let folder = sandbox.path();
        for day in 1..=6 {
            fs::write(folder.join(filename(day)), b"good archive").unwrap();
        }
        let plan = Plan::new(folder, "auto-backup", &json!(5)).unwrap();
        for day in 2..=6 {
            fs::write(folder.join(filename(day)), b"truncated").unwrap();
        }
        let current = Plan::new(folder, "auto-backup", &json!(5)).unwrap();
        assert_eq!(plan.entries, current.entries);
        assert_ne!(plan.token, current.token);
        assert!(plan.prune(folder).is_err());
        assert_eq!(fs::read(folder.join(filename(1))).unwrap(), b"good archive");
    }

    #[test]
    fn write_token_changes_with_settings_and_sealed_reference() {
        let settings = json!({"frequency":"daily","retention":{"auto-backup":5}});
        let root = Path::new("saves");
        let token = write_token(root, &settings, Some("sealed-A")).unwrap();
        assert_eq!(
            token,
            write_token(root, &settings, Some("sealed-A")).unwrap()
        );
        assert_ne!(token, write_token(root, &settings, None).unwrap());
        assert_ne!(
            token,
            write_token(root, &settings, Some("sealed-B")).unwrap()
        );
        assert_ne!(
            token,
            write_token(Path::new("other"), &settings, Some("sealed-A")).unwrap()
        );
        assert_ne!(
            token,
            write_token(root, &json!({"frequency":"off"}), Some("sealed-A")).unwrap()
        );
    }

    #[test]
    fn checked_rotation_preserves_external_changed_and_backdated_copies() {
        for mode in [
            "verified",
            "external",
            "changed",
            "backdated",
            "lost",
            "same-stamp",
            "sole-readable",
            "old-receipts",
            "restoring",
        ] {
            let sandbox = tempfile::tempdir().unwrap();
            let folder = sandbox.path();
            let journal = folder.join("journal.json");
            let limit = json!(5);
            for day in 2..=6 {
                let file = filename(day);
                fs::write(folder.join(&file), [day]).unwrap();
                if mode != "external" || day != 2 {
                    record_checked_backup(
                        &journal,
                        folder,
                        &file,
                        &limit,
                        format!("{:x}", Sha256::digest([day])),
                        &[],
                    )
                    .unwrap();
                }
            }
            if mode == "changed" {
                fs::write(folder.join(filename(2)), b"replaced").unwrap();
            }
            if matches!(mode, "same-stamp" | "sole-readable" | "old-receipts") {
                // A replacement can preserve every observable timestamp and the size.
                // Simulate that filesystem without altering the verified byte digest.
                let mut receipts = load_json(&journal);
                for (index, row) in receipts["auto-backup"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .enumerate()
                {
                    if mode == "old-receipts" {
                        row.as_array_mut().unwrap().truncate(2);
                    } else if (index == 0) == (mode == "same-stamp") {
                        let path = folder.join(row[0].as_str().unwrap());
                        fs::write(&path, [99]).unwrap();
                        row[1] = stamp(&path).unwrap();
                    }
                }
                write_json(&journal, &receipts).unwrap();
            }
            if mode == "lost" {
                fs::remove_file(&journal).unwrap();
            }
            let mut inputs = Vec::new();
            if mode == "restoring" {
                inputs.push(stamp(&folder.join(filename(2))).unwrap());
            }
            let new = filename(if mode == "backdated" { 1 } else { 7 });
            fs::write(folder.join(&new), b"verified").unwrap();
            record_checked_backup(
                &journal,
                folder,
                &new,
                &limit,
                format!("{:x}", Sha256::digest(b"verified")),
                &inputs,
            )
            .unwrap();
            if mode == "restoring" {
                assert_eq!(fs::read(folder.join(filename(2))).unwrap(), [2]);
            }
            assert_eq!(fs::read(folder.join(new)).unwrap(), b"verified");
            assert_eq!(
                folder.join(filename(2)).exists(),
                mode != "verified",
                "{mode}"
            );
            assert!(folder.join(filename(3)).exists());
        }
    }

    #[test]
    fn interrupted_transfer_does_not_prune_or_replace_an_existing_archive() {
        let folder = tempfile::tempdir().unwrap();
        for day in 1..=5 {
            fs::write(folder.path().join(filename(day)), [day]).unwrap();
        }
        let transfers = Transfers::default();
        let id = transfers
            .write(
                "main",
                folder.path().join(filename(6)),
                8,
                LIMIT,
                WriteKind::Backup,
            )
            .unwrap();
        assert!(transfers
            .finish("main", &id, WriteKind::Backup, |_| Ok(()))
            .is_err());
        transfers.call("main", "fileCancel", &[id]).unwrap();
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 5);
        assert_eq!(fs::read(folder.path().join(filename(1))).unwrap(), [1]);
    }
}
