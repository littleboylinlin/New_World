use crate::error;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{File, Metadata};
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tempfile::NamedTempFile;
use uuid::Uuid;

pub const CHUNK_BYTES: usize = 256 * 1024;

#[derive(Default)]
pub struct Transfers(Mutex<HashMap<Uuid, Transfer>>);

struct Transfer {
    owner: String,
    touched: Instant,
    remaining: u64,
    data: TransferData,
}

enum TransferData {
    Read(File, Metadata),
    Write {
        file: NamedTempFile,
        destination: PathBuf,
        digest: Box<Sha256>,
    },
}

impl Transfers {
    pub fn read(&self, owner: &str, path: &Path, limit: u64) -> Result<Value, String> {
        let file = File::open(path).map_err(error)?;
        let metadata = file.metadata().map_err(error)?;
        let size = metadata.len();
        if !metadata.is_file() || size == 0 || size > limit {
            return Err("Invalid file size".into());
        }
        let name = path
            .file_name()
            .ok_or("Invalid filename")?
            .to_string_lossy();
        let id = self.insert(owner, TransferData::Read(file, metadata), size)?;
        Ok(json!({ "id": id.to_string(), "name": name, "size": size }))
    }

    pub fn write(
        &self,
        owner: &str,
        destination: PathBuf,
        size: u64,
        limit: u64,
    ) -> Result<Value, String> {
        if size == 0 || size > limit {
            return Err("Invalid file size".into());
        }
        let directory = destination.parent().ok_or("Invalid destination")?;
        let file = NamedTempFile::new_in(directory).map_err(error)?;
        let id = self.insert(
            owner,
            TransferData::Write {
                file,
                destination,
                digest: Box::new(Sha256::new()),
            },
            size,
        )?;
        Ok(json!(id.to_string()))
    }

    fn insert(&self, owner: &str, data: TransferData, remaining: u64) -> Result<Uuid, String> {
        let mut map = self.0.lock().unwrap();
        map.retain(|_, transfer| transfer.touched.elapsed() < Duration::from_secs(300));
        if map.len() >= 16 {
            return Err("Too many open file transfers".into());
        }
        let id = Uuid::new_v4();
        map.insert(
            id,
            Transfer {
                owner: owner.into(),
                data,
                remaining,
                touched: Instant::now(),
            },
        );
        Ok(id)
    }

    pub fn call(&self, owner: &str, method: &str, args: &[Value]) -> Result<Value, String> {
        let id = args
            .first()
            .and_then(Value::as_str)
            .and_then(|id| Uuid::parse_str(id).ok())
            .ok_or("Invalid file transfer")?;
        let mut map = self.0.lock().unwrap();
        let transfer = map
            .get_mut(&id)
            .filter(|item| item.owner == owner)
            .ok_or("Invalid file transfer")?;
        transfer.touched = Instant::now();

        match (method, &mut transfer.data) {
            ("fileRead", TransferData::Read(file, metadata)) => {
                let mut bytes = vec![0; transfer.remaining.min(CHUNK_BYTES as u64) as usize];
                file.read_exact(&mut bytes).map_err(error)?;
                transfer.remaining -= bytes.len() as u64;
                if transfer.remaining == 0 {
                    let current = file.metadata().map_err(error)?;
                    if current.len() != metadata.len()
                        || current.modified().ok() != metadata.modified().ok()
                    {
                        return Err("File changed while reading".into());
                    }
                    map.remove(&id);
                }
                Ok(json!(STANDARD.encode(bytes)))
            }
            ("fileWrite", TransferData::Write { file, digest, .. }) => {
                let value = args
                    .get(1)
                    .and_then(Value::as_str)
                    .filter(|value| value.len() <= CHUNK_BYTES.div_ceil(3) * 4)
                    .ok_or("Invalid file chunk")?;
                let bytes = STANDARD.decode(value).map_err(error)?;
                if bytes.is_empty()
                    || bytes.len() > CHUNK_BYTES
                    || bytes.len() as u64 > transfer.remaining
                {
                    return Err("Invalid file chunk size".into());
                }
                file.write_all(&bytes).map_err(error)?;
                digest.update(&bytes);
                transfer.remaining -= bytes.len() as u64;
                Ok(Value::Null)
            }
            ("fileCancel", _) => {
                map.remove(&id);
                Ok(Value::Null)
            }
            _ => Err("Invalid file transfer operation".into()),
        }
    }

    pub fn finish(
        &self,
        owner: &str,
        id: &Value,
        extension: &str,
        validate: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<PathBuf, String> {
        let id = id
            .as_str()
            .and_then(|id| Uuid::parse_str(id).ok())
            .ok_or("Invalid file transfer")?;
        let mut map = self.0.lock().unwrap();
        let transfer = map.get(&id).ok_or("Invalid file transfer")?;
        if transfer.owner != owner || transfer.remaining != 0 {
            return Err("Incomplete file transfer".into());
        }
        let TransferData::Write {
            mut file,
            destination,
            digest,
        } = map.remove(&id).unwrap().data
        else {
            return Err("Invalid file transfer".into());
        };
        drop(map);
        if !has_extension(&destination, extension) {
            return Err("Invalid destination type".into());
        }
        validate(&destination)?;
        file.as_file().sync_all().map_err(error)?;
        file.rewind().map_err(error)?;
        let mut actual = Sha256::new();
        std::io::copy(&mut file, &mut actual).map_err(error)?;
        if actual.finalize() != digest.finalize() {
            return Err("File write verification failed".into());
        }
        file.persist(&destination).map_err(error)?;
        Ok(destination)
    }

    pub fn clear(&self, owner: &str) {
        self.0
            .lock()
            .unwrap()
            .retain(|_, transfer| transfer.owner != owner);
    }
}

pub fn has_extension(path: &Path, extension: &str) -> bool {
    path.is_absolute()
        && path
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case(extension))
}

pub fn file_name(name: &Value, max: usize, fallback: &str) -> Result<String, String> {
    let name = name
        .as_str()
        .filter(|name| name.encode_utf16().count() <= max)
        .ok_or("Invalid filename")?;
    let name = name
        .replace(['<', '>', ':', '"', '/', '\\', '|', '?', '*'], "_")
        .chars()
        .map(|ch| if ch < ' ' { '_' } else { ch })
        .collect::<String>();
    let name = name.trim_end_matches(['.', ' ']);
    Ok(if name.is_empty() {
        fallback.into()
    } else {
        name.into()
    })
}
