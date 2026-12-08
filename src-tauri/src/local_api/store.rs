use crate::{error, load_json, write_json};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use uuid::Uuid;

const DEFAULT_PORT: u16 = 47831;
const MAX_CLIENTS: usize = 32;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Permission {
    Create,
    Read,
    Update,
    Delete,
}

impl Permission {
    pub fn name(self) -> &'static str {
        match self {
            Self::Create => "create",
            Self::Read => "read",
            Self::Update => "update",
            Self::Delete => "delete",
        }
    }
}

#[derive(Clone, Default, Serialize, PartialEq, Eq)]
struct Permissions {
    create: bool,
    read: bool,
    update: bool,
    delete: bool,
}

impl Permissions {
    fn read(value: &Value) -> Self {
        Self {
            create: value["create"] == true,
            read: value["read"] == true,
            update: value["update"] == true,
            delete: value["delete"] == true,
        }
    }
}

#[derive(Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Scope {
    mode: &'static str,
    work_ids: Vec<String>,
}

impl Scope {
    fn read(value: &Value) -> Self {
        let mode = match value["mode"].as_str() {
            Some("all") => "all",
            Some("selected") => "selected",
            _ => "none",
        };
        let mut work_ids = Vec::new();
        if mode == "selected" {
            for id in value["workIds"].as_array().into_iter().flatten() {
                if let Some(id) = client_id(id) {
                    if !work_ids.iter().any(|saved| saved == id) {
                        work_ids.push(id.to_owned());
                    }
                }
                if work_ids.len() == 500 {
                    break;
                }
            }
        }
        Self { mode, work_ids }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Client {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    token_hash: String,
    token_prefix: String,
    permissions: Permissions,
    scope: Scope,
    created_at: Value,
    updated_at: Value,
    last_used_at: Value,
}

impl Client {
    fn from_config(value: &Value) -> Option<Self> {
        let id = client_id(&value["id"])?;
        let hash = value["tokenHash"].as_str()?;
        if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        let created = value["createdAt"]
            .as_number()
            .map_or(json!(now()), |n| json!(n));
        let updated = value["updatedAt"]
            .as_number()
            .map_or_else(|| created.clone(), |n| json!(n));
        Some(Self {
            id: id.into(),
            name: name(&value["name"], "AI Client"),
            enabled: value["enabled"] == true,
            token_hash: hash.to_ascii_lowercase(),
            token_prefix: value["tokenPrefix"]
                .as_str()
                .unwrap_or("nw_ai_")
                .chars()
                .take(24)
                .collect(),
            permissions: Permissions::read(&value["permissions"]),
            scope: Scope::read(&value["scope"]),
            created_at: created,
            updated_at: updated,
            last_used_at: value["lastUsedAt"]
                .as_number()
                .map_or(Value::Null, |n| json!(n)),
        })
    }

    pub fn public(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "enabled": self.enabled, "tokenPrefix": self.token_prefix,
            "permissions": self.permissions, "scope": self.scope,
            "createdAt": self.created_at, "updatedAt": self.updated_at, "lastUsedAt": self.last_used_at,
        })
    }

    pub fn capability(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "enabled": self.enabled,
            "permissions": self.permissions, "scope": self.scope })
    }

    pub fn permits(&self, permission: Permission) -> bool {
        match permission {
            Permission::Create => self.permissions.create,
            Permission::Read => self.permissions.read,
            Permission::Update => self.permissions.update,
            Permission::Delete => self.permissions.delete,
        }
    }

    pub fn allows_work(&self, work: Option<&str>) -> bool {
        match self.scope.mode {
            "all" => true,
            "selected" => {
                work.is_none_or(|id| self.scope.work_ids.iter().any(|work_id| work_id == id))
            }
            _ => false,
        }
    }

    pub fn authorization_changed(&self, previous: &Self) -> bool {
        !self.enabled
            || !self.permits(Permission::Delete)
            || self.scope.mode != previous.scope.mode
            || (self.scope.mode == "selected"
                && previous
                    .scope
                    .work_ids
                    .iter()
                    .any(|id| !self.scope.work_ids.contains(id)))
    }

    pub fn same_token(&self, previous: &Self) -> bool {
        bool::from(
            self.token_hash
                .as_bytes()
                .ct_eq(previous.token_hash.as_bytes()),
        )
    }
}

#[derive(Clone, Serialize)]
struct Config {
    version: u8,
    enabled: bool,
    port: u16,
    clients: Vec<Client>,
}

pub struct Store {
    config: Config,
    path: PathBuf,
    audit_path: PathBuf,
}

impl Store {
    pub fn new(root: &Path) -> Self {
        let path = root.join("NewWorld-ai.json");
        let value = load_json(&path);
        let mut clients: Vec<Client> = Vec::new();
        for client in value["clients"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Client::from_config)
        {
            if !clients.iter().any(|saved| saved.id == client.id) {
                clients.push(client);
            }
            if clients.len() == MAX_CLIENTS {
                break;
            }
        }
        Self {
            config: Config {
                version: 1,
                enabled: value["enabled"] == true,
                port: port(&value["port"]).unwrap_or(DEFAULT_PORT),
                clients,
            },
            path,
            audit_path: root.join("NewWorld-ai-audit.jsonl"),
        }
    }

    pub fn enabled(&self) -> bool {
        self.config.enabled
    }

    pub fn port(&self) -> u16 {
        self.config.port
    }

    pub fn state(&self) -> Value {
        json!({ "version": self.config.version, "enabled": self.enabled(), "port": self.port(),
            "clients": self.config.clients.iter().map(Client::public).collect::<Vec<_>>() })
    }

    pub fn client(&self, id: &str) -> Option<Client> {
        self.config
            .clients
            .iter()
            .find(|client| client.id == id)
            .cloned()
    }

    fn save(&mut self, next: Config) -> Result<(), String> {
        write_json(&self.path, &serde_json::to_value(&next).map_err(error)?)?;
        self.config = next;
        Ok(())
    }

    pub fn set_enabled(&mut self, enabled: bool) -> Result<(), String> {
        self.save(Config {
            enabled,
            ..self.config.clone()
        })
    }

    pub fn set_port(&mut self, value: &Value) -> Result<(), String> {
        let port = port(value).ok_or("Invalid AI bridge port; expected integer 1024-65535.")?;
        self.save(Config {
            port,
            ..self.config.clone()
        })
    }

    pub fn create(&mut self, input: &Value) -> Result<(Client, String), String> {
        let mut next = self.config.clone();
        if next.clients.len() == MAX_CLIENTS {
            return Err(format!(
                "Maximum number of AI clients ({MAX_CLIENTS}) reached."
            ));
        }
        let token = token()?;
        let timestamp = json!(now());
        let client = Client {
            id: Uuid::new_v4().to_string(),
            name: name(&input["name"], "AI Client"),
            enabled: input["enabled"] == true,
            token_hash: hash(&token),
            token_prefix: token[..14].into(),
            permissions: Permissions::read(&input["permissions"]),
            scope: Scope::read(&input["scope"]),
            created_at: timestamp.clone(),
            updated_at: timestamp,
            last_used_at: Value::Null,
        };
        next.clients.push(client.clone());
        self.save(next)?;
        Ok((client, token))
    }

    fn edit(&mut self, id: &str, change: impl FnOnce(&mut Client)) -> Result<Client, String> {
        let mut next = self.config.clone();
        let client = next
            .clients
            .iter_mut()
            .find(|client| client.id == id)
            .ok_or("AI client not found.")?;
        change(client);
        let updated = client.clone();
        self.save(next)?;
        Ok(updated)
    }

    pub fn update(&mut self, id: &str, patch: &Value) -> Result<Client, String> {
        self.edit(id, |client| {
            if let Some(value) = patch.get("name") {
                client.name = name(value, &client.name);
            }
            if let Some(value) = patch.get("enabled") {
                client.enabled = *value == true;
            }
            if let Some(value) = patch.get("permissions") {
                client.permissions = Permissions::read(value);
            }
            if let Some(value) = patch.get("scope") {
                client.scope = Scope::read(value);
            }
            client.updated_at = json!(now());
        })
    }

    pub fn rotate(&mut self, id: &str) -> Result<(Client, String), String> {
        let token = token()?;
        let client = self.edit(id, |client| {
            client.token_hash = hash(&token);
            client.token_prefix = token[..14].into();
            client.updated_at = json!(now());
        })?;
        Ok((client, token))
    }

    pub fn delete(&mut self, id: &str) -> Result<(), String> {
        let mut next = self.config.clone();
        next.clients.retain(|client| client.id != id);
        self.save(next)
    }

    pub fn authenticate(&self, token: &str) -> Option<Client> {
        if !token.starts_with("nw_ai_") || !(20..=256).contains(&token.len()) {
            return None;
        }
        let incoming = hash(token);
        let mut found = None;
        for client in &self.config.clients {
            if bool::from(incoming.as_bytes().ct_eq(client.token_hash.as_bytes())) {
                found = Some(client);
            }
        }
        found.cloned()
    }

    pub fn touch(&mut self, id: &str) -> Result<(), String> {
        self.edit(id, |client| client.last_used_at = json!(now()))
            .map(|_| ())
    }

    pub fn append_audit(&self, row: &mut Value) -> std::io::Result<()> {
        row["id"] = json!(Uuid::new_v4());
        row["timestamp"] = json!(now());
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        writeln!(options.open(&self.audit_path)?, "{row}")?;
        let text = fs::read_to_string(&self.audit_path)?;
        let lines: Vec<_> = text.lines().filter(|line| !line.is_empty()).collect();
        if lines.len() > 2000 {
            let retained = lines[lines.len() - 1000..].join("\n") + "\n";
            crate::write_atomic(&self.audit_path, retained.as_bytes())
                .map_err(std::io::Error::other)?;
        }
        Ok(())
    }

    pub fn audit(&self, limit: usize) -> Vec<Value> {
        fs::read_to_string(&self.audit_path)
            .unwrap_or_default()
            .lines()
            .rev()
            .filter(|line| !line.is_empty())
            .take(limit.clamp(1, 500))
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect()
    }

    pub fn clear_audit(&self) -> Result<(), String> {
        match fs::remove_file(&self.audit_path) {
            Ok(()) => Ok(()),
            Err(problem) if problem.kind() == ErrorKind::NotFound => Ok(()),
            Err(problem) => Err(error(problem)),
        }
    }
}

fn port(value: &Value) -> Option<u16> {
    let number = value
        .as_u64()
        .or_else(|| value.as_str()?.trim().parse().ok())?;
    u16::try_from(number).ok().filter(|number| *number >= 1024)
}

fn name(value: &Value, fallback: &str) -> String {
    let value = value.as_str().unwrap_or("").trim();
    if value.is_empty() {
        fallback.into()
    } else {
        value.chars().take(64).collect()
    }
}

fn client_id(value: &Value) -> Option<&str> {
    let value = value.as_str()?.trim();
    (!value.is_empty() && value.encode_utf16().count() <= 128).then_some(value)
}

fn token() -> Result<String, String> {
    let mut bytes = [0; 24];
    getrandom::fill(&mut bytes).map_err(error)?;
    Ok(format!("nw_ai_{}", URL_SAFE_NO_PAD.encode(bytes)))
}

fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
