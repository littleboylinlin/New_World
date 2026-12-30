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
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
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
        kind: WriteKind,
        project: Option<crate::project::Replacement>,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum WriteKind {
    Project,
    Backup,
    Download,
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
        kind: WriteKind,
    ) -> Result<Value, String> {
        self.begin_write(owner, destination, size, limit, kind, None)
    }

    pub(crate) fn write_project(
        &self,
        owner: &str,
        destination: PathBuf,
        size: u64,
        limit: u64,
        project: Option<crate::project::Replacement>,
    ) -> Result<Value, String> {
        self.begin_write(owner, destination, size, limit, WriteKind::Project, project)
    }

    fn begin_write(
        &self,
        owner: &str,
        destination: PathBuf,
        size: u64,
        limit: u64,
        kind: WriteKind,
        project: Option<crate::project::Replacement>,
    ) -> Result<Value, String> {
        if (size == 0 && kind != WriteKind::Download) || size > limit {
            return Err("Invalid file size".into());
        }
        if !destination.is_absolute() {
            return Err("Invalid destination".into());
        }
        let directory = destination.parent().ok_or("Invalid destination")?;
        let file = NamedTempFile::new_in(directory).map_err(error)?;
        let id = self.insert(
            owner,
            TransferData::Write {
                file,
                destination,
                digest: Box::new(Sha256::new()),
                kind,
                project,
            },
            size,
        )?;
        Ok(json!(id.to_string()))
    }

    fn insert(&self, owner: &str, data: TransferData, remaining: u64) -> Result<Uuid, String> {
        let mut map = crate::lock(&self.0);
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
        let mut map = crate::lock(&self.0);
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
        kind: WriteKind,
        validate: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<PathBuf, String> {
        self.finish_checked(owner, id, kind, validate)
            .map(|(path, _)| path)
    }

    /// Return a receipt for the exact bytes received and re-read from the
    /// temporary file. Do not fingerprint whatever later occupies the path.
    pub fn finish_checked(
        &self,
        owner: &str,
        id: &Value,
        kind: WriteKind,
        validate: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<(PathBuf, String), String> {
        let id = id
            .as_str()
            .and_then(|id| Uuid::parse_str(id).ok())
            .ok_or("Invalid file transfer")?;
        let mut map = crate::lock(&self.0);
        let transfer = map.get(&id).ok_or("Invalid file transfer")?;
        if transfer.owner != owner || transfer.remaining != 0 {
            return Err("Incomplete file transfer".into());
        }
        if !matches!(&transfer.data, TransferData::Write { kind: actual, .. } if *actual == kind) {
            return Err("Invalid file transfer".into());
        }
        let Some(removed) = map.remove(&id) else {
            return Err("Invalid file transfer".into());
        };
        let TransferData::Write {
            mut file,
            destination,
            digest,
            project,
            ..
        } = removed.data
        else {
            return Err("Invalid file transfer".into());
        };
        drop(map);
        let extension = match kind {
            WriteKind::Project => Some("newworld"),
            WriteKind::Backup => Some("zip"),
            WriteKind::Download => None,
        };
        if extension.is_some_and(|ext| !has_extension(&destination, ext)) {
            return Err("Invalid destination type".into());
        }
        validate(&destination)?;
        file.as_file().sync_all().map_err(error)?;
        file.rewind().map_err(error)?;
        let mut actual = Sha256::new();
        std::io::copy(&mut file, &mut actual).map_err(error)?;
        let expected = digest.finalize();
        if actual.finalize() != expected {
            return Err("File write verification failed".into());
        }
        if kind == WriteKind::Backup {
            // A same-second backup or external file may have appeared during the transfer.
            file.persist_noclobber(&destination).map_err(error)?;
        } else if kind == WriteKind::Project {
            crate::project::publish(file, &destination, project)?;
        } else {
            file.persist(&destination).map_err(error)?;
        }
        Ok((destination, format!("{expected:x}")))
    }

    pub fn clear(&self, owner: &str) {
        crate::lock(&self.0).retain(|_, transfer| transfer.owner != owner);
    }
}

pub fn download(window: &WebviewWindow, method: &str, args: &[Value]) -> Result<Value, String> {
    let transfers = window.state::<Transfers>();
    let first = args.first().ok_or("Invalid download request")?;
    if method == "finishDownload" {
        transfers.finish(window.label(), first, WriteKind::Download, |_| Ok(()))?;
        return Ok(Value::Null);
    }

    const MAX_SAFE_JS_SIZE: u64 = (1 << 53) - 1;
    let name = file_name(first, 255, "New World")?;
    let size = args
        .get(1)
        .and_then(Value::as_u64)
        .filter(|size| *size <= MAX_SAFE_JS_SIZE)
        .ok_or("Invalid file size")?;
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(window)
        .set_file_name(name);
    if let Some(downloads) = dirs::download_dir().filter(|path| path.is_dir()) {
        dialog = dialog.set_directory(downloads);
    }
    let Some(selection) = dialog.blocking_save_file() else {
        return Ok(Value::Null);
    };
    transfers.write(
        window.label(),
        selection.into_path().map_err(error)?,
        size,
        MAX_SAFE_JS_SIZE,
        WriteKind::Download,
    )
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_keeps_existing_file_until_the_selected_bytes_are_complete() {
        let temp = tempfile::tempdir().unwrap();
        let target = temp.path().join("原稿");
        std::fs::write(&target, "previous").unwrap();
        let transfers = Transfers::default();
        let ticket = transfers
            .write("main", target.clone(), 5, 5, WriteKind::Download)
            .unwrap();
        assert!(transfers
            .finish("main", &ticket, WriteKind::Download, |_| Ok(()))
            .is_err());
        transfers
            .call(
                "main",
                "fileWrite",
                &[ticket.clone(), json!(STANDARD.encode("draft"))],
            )
            .unwrap();
        assert!(transfers
            .finish("main", &ticket, WriteKind::Project, |_| Ok(()))
            .is_err());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "previous");
        transfers
            .finish("main", &ticket, WriteKind::Download, |_| Ok(()))
            .unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "draft");

        let ticket = transfers
            .write("main", target.clone(), 0, 5, WriteKind::Download)
            .unwrap();
        transfers.call("main", "fileCancel", &[ticket]).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "draft");
    }

    #[test]
    fn backup_cannot_overwrite_a_file_created_during_transfer() {
        let folder = tempfile::tempdir().unwrap();
        let destination = folder.path().join("backup.zip");
        let transfers = Transfers::default();
        let ticket = transfers
            .write("main", destination.clone(), 3, 3, WriteKind::Backup)
            .unwrap();
        transfers
            .call(
                "main",
                "fileWrite",
                &[ticket.clone(), json!(STANDARD.encode("new"))],
            )
            .unwrap();
        std::fs::write(&destination, b"unchanged").unwrap();
        assert!(transfers
            .finish("main", &ticket, WriteKind::Backup, |_| Ok(()))
            .is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"unchanged");
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
    }
}
