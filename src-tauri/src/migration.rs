use crate::error;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::Path,
};
use uuid::Uuid;

pub const EXPORT: &str = "NewWorld-migration/library.ndjson";
const CHUNK: u64 = 256 * 1024;
const MAX_LINE: u64 = 128 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Entry {
    Header {
        format: String,
        schema: u32,
        #[serde(rename = "sourceVersion")]
        source_version: String,
    },
    Record {
        index: usize,
        value: [Value; 2],
    },
    Binary {
        id: Uuid,
        offset: u64,
        data: String,
    },
    Manifest {
        #[serde(flatten)]
        value: Value,
    },
    Checksum {
        sha256: String,
    },
}

#[derive(Clone, Copy)]
struct VerifiedLine {
    position: u64,
    digest: [u8; 32],
}

impl VerifiedLine {
    fn new(position: u64, line: &[u8]) -> Self {
        Self {
            position,
            digest: Sha256::digest(line).into(),
        }
    }
}

struct Chunk {
    line: VerifiedLine,
    length: u64,
}

pub struct Snapshot {
    file: BufReader<File>,
    rows: Vec<VerifiedLine>,
    binaries: HashMap<Uuid, Vec<Chunk>>,
    pub manifest: Value,
    pub checksum: String,
    footer: u64,
}

fn next_line(file: &mut BufReader<File>, line: &mut Vec<u8>) -> Result<bool, String> {
    line.clear();
    let size = file
        .take(MAX_LINE + 1)
        .read_until(b'\n', line)
        .map_err(error)?;
    if size == 0 {
        return Ok(false);
    }
    if size as u64 > MAX_LINE || line.last() != Some(&b'\n') {
        return Err("Invalid migration line".into());
    }
    Ok(true)
}

fn entry(line: &[u8]) -> Result<Entry, String> {
    serde_json::from_slice(line).map_err(error)
}

impl Snapshot {
    fn published(path: &Path) -> Result<BufReader<File>, String> {
        if path
            .with_file_name(".library.ndjson.tmp")
            .try_exists()
            .map_err(error)?
        {
            return Err("Electron has not finished exporting the latest library".into());
        }
        if !fs::symlink_metadata(path).map_err(error)?.is_file() {
            return Err("Invalid migration file".into());
        }
        Ok(BufReader::new(File::open(path).map_err(error)?))
    }

    // Electron publishes by atomic rename. Reopen by path so an old handle cannot
    // acknowledge an export superseded while IndexedDB was being restored.
    pub fn confirm_current(&self, path: &Path) -> Result<(), String> {
        let mut file = Self::published(path)?;
        file.seek(SeekFrom::Start(self.footer)).map_err(error)?;
        let mut line = Vec::new();
        next_line(&mut file, &mut line)?;
        match entry(&line)? {
            Entry::Checksum { sha256 }
                if sha256 == self.checksum && !next_line(&mut file, &mut line)? =>
            {
                Ok(())
            }
            _ => Err("A newer migration export is available".into()),
        }
    }

    pub fn open(path: &Path) -> Result<Self, String> {
        let mut file = Self::published(path)?;
        let mut line = Vec::new();
        let mut hash = Sha256::new();
        let mut rows = Vec::new();
        let mut binaries = HashMap::<Uuid, Vec<Chunk>>::new();
        next_line(&mut file, &mut line)?;
        match entry(&line)? {
            Entry::Header {
                format,
                schema: 1,
                source_version,
            } if format == "NewWorld"
                && !source_version.is_empty()
                && source_version.len() <= 64 => {}
            _ => return Err("Unsupported migration version".into()),
        }
        hash.update(&line);
        let mut position = line.len() as u64;
        let manifest = loop {
            if !next_line(&mut file, &mut line)? {
                return Err("Missing migration manifest".into());
            }
            hash.update(&line);
            match entry(&line)? {
                Entry::Record { index, .. } if index == rows.len() => {
                    rows.push(VerifiedLine::new(position, &line))
                }
                Entry::Binary { id, offset, data } => {
                    let chunks = binaries.entry(id).or_default();
                    if offset != chunks.len() as u64 * CHUNK
                        || chunks.last().is_some_and(|chunk| chunk.length != CHUNK)
                        || data.len() as u64 > CHUNK.div_ceil(3) * 4
                    {
                        return Err("Invalid migration chunk sequence".into());
                    }
                    let bytes = STANDARD.decode(data).map_err(error)?;
                    if bytes.is_empty() || bytes.len() as u64 > CHUNK {
                        return Err("Invalid migration chunk size".into());
                    }
                    chunks.push(Chunk {
                        line: VerifiedLine::new(position, &line),
                        length: bytes.len() as u64,
                    });
                }
                Entry::Manifest { value }
                    if value["records"] == rows.len()
                        && value["databases"].is_array()
                        && value["local"].is_array() =>
                {
                    break value
                }
                _ => return Err("Invalid migration record sequence".into()),
            }
            position += line.len() as u64;
        };
        let footer = position + line.len() as u64;
        next_line(&mut file, &mut line)?;
        let checksum = format!("{:x}", hash.finalize());
        match entry(&line)? {
            Entry::Checksum { sha256 }
                if sha256 == checksum && !next_line(&mut file, &mut line)? => {}
            _ => return Err("Migration checksum does not match".into()),
        }
        Ok(Self {
            file,
            rows,
            binaries,
            manifest,
            checksum,
            footer,
        })
    }

    fn read_entry(&mut self, verified: VerifiedLine) -> Result<Entry, String> {
        self.file
            .seek(SeekFrom::Start(verified.position))
            .map_err(error)?;
        let mut line = Vec::new();
        next_line(&mut self.file, &mut line)?;
        // The export may have been edited in place between verification and IPC.
        if Sha256::digest(&line)[..] != verified.digest {
            return Err("Migration data changed after verification".into());
        }
        entry(&line)
    }

    pub fn row(&mut self, index: u64) -> Result<Value, String> {
        let index = usize::try_from(index).map_err(error)?;
        let position = *self.rows.get(index).ok_or("Unknown migration record")?;
        match self.read_entry(position)? {
            Entry::Record {
                index: actual,
                value,
            } if index == actual => Ok(Value::Array(value.into())),
            _ => Err("Invalid migration record".into()),
        }
    }

    pub fn bytes(&mut self, id: Uuid, offset: u64, length: u64) -> Result<Value, String> {
        if !offset.is_multiple_of(CHUNK) {
            return Err("Invalid migration offset".into());
        }
        let index = usize::try_from(offset / CHUNK).map_err(error)?;
        let chunk = self
            .binaries
            .get(&id)
            .and_then(|b| b.get(index))
            .ok_or("Unknown migration chunk")?;
        if chunk.length != length {
            return Err("Invalid migration length".into());
        }
        match self.read_entry(chunk.line)? {
            Entry::Binary {
                id: actual,
                offset: start,
                data,
            } if actual == id && start == offset => Ok(Value::String(data)),
            _ => Err("Invalid migration binary".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_changes_between_export_verification_and_import() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("library.ndjson");
        let payload = concat!(
            r#"{"kind":"header","format":"NewWorld","schema":1,"sourceVersion":"0.32.1"}"#,
            "\n",
            r#"{"kind":"record","index":0,"value":[1,"book"]}"#,
            "\n",
            r#"{"kind":"binary","id":"00000000-0000-0000-0000-000000000000","offset":0,"data":"AQ=="}"#,
            "\n",
            r#"{"kind":"manifest","records":1,"databases":[],"local":[]}"#,
            "\n"
        );
        let footer = serde_json::json!({"kind": "checksum", "sha256": format!("{:x}", Sha256::digest(payload))});
        let contents = format!("{payload}{footer}\n");
        fs::write(&path, &contents).unwrap();
        let mut snapshot = Snapshot::open(&path).unwrap();
        snapshot.confirm_current(&path).unwrap();
        let temp = path.with_file_name(".library.ndjson.tmp");
        fs::write(&temp, "partial").unwrap();
        assert!(snapshot.confirm_current(&path).is_err());
        assert!(Snapshot::open(&path).is_err());
        fs::remove_file(temp).unwrap();
        let updated = payload.replace("book", "edit");
        let other_footer = serde_json::json!({"kind": "checksum", "sha256": format!("{:x}", Sha256::digest(&updated))});
        fs::write(&path, format!("{updated}{other_footer}\n")).unwrap();
        assert!(Snapshot::open(&path).is_ok());
        assert!(snapshot.confirm_current(&path).is_err());
        fs::write(&path, &contents).unwrap();
        assert_eq!(snapshot.row(0).unwrap()[1], "book");
        assert_eq!(snapshot.bytes(Uuid::nil(), 0, 1).unwrap(), "AQ==");
        fs::write(
            &path,
            contents.replace("book", "lost").replace("AQ==", "Ag=="),
        )
        .unwrap();
        assert!(snapshot.row(0).is_err());
        assert!(snapshot.bytes(Uuid::nil(), 0, 1).is_err());
        assert!(Snapshot::open(&path).is_err());
    }
}
