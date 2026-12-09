use crate::{error, load_json, write_atomic, write_json};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

const MANIFEST: &str = include_str!("../../public/locales/manifest.json");
const EN: &[u8] = include_bytes!("../../public/locales/New-World-lang-en.json");
const ZH: &[u8] = include_bytes!("../../public/locales/New-World-lang-zh-CN.json");

pub struct Languages {
    root: PathBuf,
    manifest: Value,
    current: Mutex<Value>,
}

impl Languages {
    pub fn new(app_data: &Path) -> Result<Self, String> {
        let root = app_data.join("NewWorld-languages");
        let saved = load_json(&root.join("language.json"));
        let selected = match saved["locale"].as_str() {
            Some("zh-CN") => "zh-CN",
            Some("en") => "en",
            _ => {
                let system = sys_locale::get_locale().unwrap_or_default();
                match system.split(['-', '_']).next() {
                    Some(language) if language.eq_ignore_ascii_case("zh") => "zh-CN",
                    _ => "en",
                }
            }
        };
        let store = Self {
            root,
            manifest: serde_json::from_str(MANIFEST).map_err(error)?,
            current: Mutex::new(Value::Null),
        };
        store.activate(&json!(selected))?;
        Ok(store)
    }

    pub fn current(&self) -> Value {
        self.current.lock().unwrap().clone()
    }

    pub fn message(&self, key: &str) -> String {
        self.current.lock().unwrap()["messages"][key]
            .as_str()
            .unwrap_or(key)
            .to_owned()
    }

    pub fn activate(&self, locale: &Value) -> Result<Value, String> {
        let (locale, bundled) = match locale.as_str() {
            Some("en") => ("en", EN),
            Some("zh-CN") => ("zh-CN", ZH),
            _ => return Err("Unsupported language".into()),
        };
        let mut current = self.current.lock().unwrap();
        let version = self.manifest["version"]
            .as_str()
            .ok_or("Invalid language manifest")?;
        let path = self
            .root
            .join("packs")
            .join(version)
            .join(format!("{locale}.json"));
        let pack = match std::fs::read(&path)
            .ok()
            .and_then(|bytes| self.verify(locale, &bytes).ok())
        {
            Some(pack) => pack,
            None => {
                let pack = self.verify(locale, bundled)?;
                write_atomic(&path, bundled)?;
                pack
            }
        };
        let selection = self.root.join("language.json");
        if load_json(&selection)["locale"] != locale {
            write_json(&selection, &json!({ "locale": locale }))?;
        }
        *current = pack.clone();
        Ok(pack)
    }

    pub fn cleanup(&self) {
        let Some(version) = self.manifest["version"].as_str().and_then(stable_version) else {
            return;
        };
        let packs = self.root.join("packs");
        let Ok(versions) = fs::read_dir(packs) else {
            return;
        };
        let started = SystemTime::now();
        for entry in versions.flatten() {
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            let Some(cached) = entry.file_name().to_str().and_then(stable_version) else {
                continue;
            };
            if cached > version {
                continue;
            }
            let directory = entry.path();
            if let Ok(files) = fs::read_dir(&directory) {
                for file in files.flatten() {
                    if !file.file_type().is_ok_and(|kind| kind.is_file()) {
                        continue;
                    }
                    let name = file.file_name();
                    let Some(name) = name.to_str() else {
                        continue;
                    };
                    let obsolete = cached < version && matches!(name, "en.json" | "zh-CN.json");
                    let temp = matches!(name.split('.').next(), Some("en" | "zh-CN"))
                        && name
                            .strip_suffix(".tmp")
                            .and_then(|name| name.split_once(".json."))
                            .is_some_and(|(_, id)| uuid::Uuid::parse_str(id).is_ok())
                        && file
                            .metadata()
                            .and_then(|info| info.modified())
                            .is_ok_and(|time| time < started);
                    if obsolete || temp {
                        let _ = fs::remove_file(file.path());
                    }
                }
            }
            if cached < version {
                let _ = fs::remove_dir(directory);
            }
        }
    }

    fn verify(&self, locale: &str, bytes: &[u8]) -> Result<Value, String> {
        let metadata = &self.manifest["packs"][locale];
        let digest = format!("{:x}", Sha256::digest(bytes));
        if bytes.len() > 256 * 1024
            || metadata["size"].as_u64() != Some(bytes.len() as u64)
            || metadata["sha256"].as_str() != Some(&digest)
        {
            return Err("Invalid language pack checksum or size".into());
        }
        let pack: Value = serde_json::from_slice(bytes).map_err(error)?;
        let keys = self.manifest["keys"]
            .as_array()
            .ok_or("Invalid language manifest")?;
        let messages = pack["messages"]
            .as_object()
            .ok_or("Invalid language pack")?;
        if pack["schema"] != 1
            || pack["locale"] != locale
            || keys.len() != messages.len()
            || keys.iter().any(|key| {
                !key.as_str()
                    .and_then(|key| messages.get(key))
                    .is_some_and(Value::is_string)
            })
        {
            return Err("Invalid language pack content".into());
        }
        Ok(pack)
    }
}

fn stable_version(version: &str) -> Option<[u64; 3]> {
    let parts = version
        .split('.')
        .map(|part| {
            if part.is_empty()
                || (part.len() > 1 && part.starts_with('0'))
                || !part.bytes().all(|byte| byte.is_ascii_digit())
            {
                return None;
            }
            part.parse().ok()
        })
        .collect::<Option<Vec<_>>>()?;
    parts.try_into().ok()
}
