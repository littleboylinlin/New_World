use crate::{error, load_json, write_atomic, write_json};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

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
        let system = sys_locale::get_locale().unwrap_or_default();
        let system = system.split(['-', '_']).next().unwrap_or_default();
        let selected = match saved["locale"].as_str() {
            Some("zh-CN") => "zh-CN",
            Some("en") => "en",
            _ if system.eq_ignore_ascii_case("zh") => "zh-CN",
            _ => "en",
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
        write_json(
            &self.root.join("language.json"),
            &json!({ "locale": locale }),
        )?;
        *current = pack.clone();
        Ok(pack)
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
