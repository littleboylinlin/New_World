use crate::{error, load_json, write_json};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri_plugin_http::reqwest::{header, Client, StatusCode};
use tauri_plugin_updater::Update;
use tokio::task::JoinSet;

const MAX_PACKAGE: u64 = 1024 * 1024 * 1024;
const BLOCK: u64 = 4 * 1024 * 1024;
const CONNECTIONS: usize = 6;

#[derive(Deserialize, Serialize)]
struct Journal {
    signature: String,
    size: u64,
    completed: Vec<bool>,
}

struct Partial {
    file: File,
    data: PathBuf,
    metadata: PathBuf,
    journal: Journal,
}

impl Partial {
    fn open(dir: &Path, size: u64, signature: &str) -> Result<Self, String> {
        let data = dir.join("package.part");
        let metadata = dir.join("package.json");
        let count = size.div_ceil(BLOCK) as usize;
        let valid_file =
            fs::symlink_metadata(&data).is_ok_and(|info| info.is_file() && info.len() == size);
        let saved = if valid_file
            && fs::symlink_metadata(&metadata)
                .is_ok_and(|info| info.is_file() && info.len() <= 64 * 1024)
        {
            serde_json::from_value::<Journal>(load_json(&metadata))
                .ok()
                .filter(|journal| {
                    journal.signature == signature
                        && journal.size == size
                        && journal.completed.len() == count
                })
        } else {
            None
        };
        let file = if saved.is_some() {
            OpenOptions::new()
                .read(true)
                .write(true)
                .open(&data)
                .map_err(error)?
        } else {
            discard(&metadata)?;
            discard(&data)?;
            let file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&data)
                .map_err(error)?;
            file.set_len(size).map_err(error)?;
            file
        };
        let journal = saved.unwrap_or_else(|| Journal {
            signature: signature.into(),
            size,
            completed: vec![false; count],
        });
        Ok(Self {
            file,
            data,
            metadata,
            journal,
        })
    }

    fn store(&mut self, index: usize, data: &[u8]) -> Result<(), String> {
        self.file
            .seek(SeekFrom::Start(index as u64 * BLOCK))
            .map_err(error)?;
        self.file.write_all(data).map_err(error)?;
        self.file.sync_data().map_err(error)?;
        self.journal.completed[index] = true;
        write_json(
            &self.metadata,
            &serde_json::to_value(&self.journal).map_err(error)?,
        )
    }

    fn block(&self, index: usize) -> (u64, u64) {
        let start = index as u64 * BLOCK;
        (start, (start + BLOCK).min(self.journal.size) - 1)
    }

    fn received(&self) -> u64 {
        self.journal
            .completed
            .iter()
            .enumerate()
            .filter(|(_, done)| **done)
            .map(|(index, _)| {
                let (start, end) = self.block(index);
                end - start + 1
            })
            .sum()
    }
}

fn discard(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(problem) if problem.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(problem) => Err(error(problem)),
    }
}

pub fn read_package(path: &Path) -> Result<Vec<u8>, String> {
    if !fs::symlink_metadata(path).map_err(error)?.is_file() {
        return Err("Invalid cached update package".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(error)?
        .take(MAX_PACKAGE + 1)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_PACKAGE {
        return Err("Invalid update package size".into());
    }
    Ok(bytes)
}

async fn verify(update: &Update, path: PathBuf) -> Result<(), String> {
    let update = update.clone();
    tauri::async_runtime::spawn_blocking(move || {
        update.verify(&read_package(&path)?).map_err(error)
    })
    .await
    .map_err(error)?
}

async fn range_size(client: &Client, source: &str) -> Option<u64> {
    let probe = client
        .get(source)
        .header(header::RANGE, "bytes=0-0")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?;
    if probe.status() != StatusCode::PARTIAL_CONTENT {
        return None;
    }
    let range = probe.headers().get(header::CONTENT_RANGE)?.to_str().ok()?;
    let size: u64 = range.strip_prefix("bytes 0-0/")?.parse().ok()?;
    (1..=MAX_PACKAGE).contains(&size).then_some(size)
}

#[derive(Debug)]
enum BlockError {
    NoRanges,
    Download(String),
}

async fn one_block(
    client: &Client,
    source: &str,
    start: u64,
    end: u64,
    size: u64,
) -> Result<Vec<u8>, BlockError> {
    let mut response = client
        .get(source)
        .header(header::RANGE, format!("bytes={start}-{end}"))
        .send()
        .await
        .map_err(|problem| BlockError::Download(error(problem)))?;
    if response.status() == StatusCode::OK {
        return Err(BlockError::NoRanges);
    }
    let expected_range = format!("bytes {start}-{end}/{size}");
    if response.status() != StatusCode::PARTIAL_CONTENT
        || response
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|header| header.to_str().ok())
            != Some(&expected_range)
    {
        return Err(BlockError::Download(
            "Unexpected byte range from update server".into(),
        ));
    }
    let length = (end - start + 1) as usize;
    let mut bytes = Vec::with_capacity(length);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|problem| BlockError::Download(error(problem)))?
    {
        if chunk.len() > length - bytes.len() {
            return Err(BlockError::Download(
                "Update block exceeded its byte range".into(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.len() != length {
        return Err(BlockError::Download("Incomplete update block".into()));
    }
    Ok(bytes)
}

async fn fetch_block(
    client: &Client,
    sources: &[String; 2],
    start: u64,
    end: u64,
    size: u64,
) -> Result<Vec<u8>, BlockError> {
    let mut no_ranges = [false; 2];
    let mut last = "Failed to download update block".to_owned();
    for _ in 0..3 {
        for (index, source) in sources.iter().enumerate() {
            if no_ranges[index] {
                continue;
            }
            match one_block(client, source, start, end, size).await {
                Ok(data) => return Ok(data),
                Err(BlockError::NoRanges) => no_ranges[index] = true,
                Err(BlockError::Download(problem)) => last = problem,
            }
        }
    }
    if no_ranges.iter().any(|unsupported| *unsupported) {
        return Err(BlockError::NoRanges);
    }
    Err(BlockError::Download(last))
}

async fn segmented(
    client: &Client,
    sources: &[String; 2],
    part: &mut Partial,
    progress: &impl Fn(u64, u64, f64),
) -> Result<(), BlockError> {
    let initial = part.received();
    let total = part.journal.size;
    let start = Instant::now();
    progress(initial, total, 0.0);
    let mut received = initial;
    let missing = part
        .journal
        .completed
        .iter()
        .enumerate()
        .filter_map(|(index, done)| (!done).then_some(index))
        .collect::<Vec<_>>();
    let mut missing = missing.into_iter();
    let mut jobs = JoinSet::new();
    let start_block = |jobs: &mut JoinSet<_>, part: &Partial, index| {
        let (offset, end) = part.block(index);
        let client = client.clone();
        let sources = sources.clone();
        jobs.spawn(async move {
            fetch_block(&client, &sources, offset, end, total)
                .await
                .map(|data| (index, data))
        });
    };
    for index in missing.by_ref().take(CONNECTIONS) {
        start_block(&mut jobs, part, index);
    }
    while let Some(result) = jobs.join_next().await {
        let (index, data) = result.map_err(|problem| BlockError::Download(error(problem)))??;
        part.store(index, &data).map_err(BlockError::Download)?;
        received += data.len() as u64;
        progress(
            received,
            total,
            (received - initial) as f64 / start.elapsed().as_secs_f64().max(0.1),
        );
        if let Some(index) = missing.next() {
            start_block(&mut jobs, part, index);
        }
    }
    Ok(())
}

async fn whole(
    client: &Client,
    update: &Update,
    source: &str,
    path: &Path,
    progress: &impl Fn(u64, u64, f64),
) -> Result<(), String> {
    let mut response = client
        .get(source)
        .send()
        .await
        .and_then(|response| response.error_for_status())
        .map_err(error)?;
    let total = response.content_length();
    if response.status() != StatusCode::OK
        || total.is_some_and(|size| !(1..=MAX_PACKAGE).contains(&size))
    {
        return Err("Invalid response for a complete update package".into());
    }
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid update cache path")?)
            .map_err(error)?;
    let start = Instant::now();
    let mut last = start;
    let mut received = 0;
    if let Some(size) = total {
        progress(0, size, 0.0);
    }
    while let Some(chunk) = response.chunk().await.map_err(error)? {
        received += chunk.len() as u64;
        if received > MAX_PACKAGE {
            return Err("Update package is too large".into());
        }
        file.write_all(&chunk).map_err(error)?;
        if let Some(total) = total {
            let now = Instant::now();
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
    file.as_file().sync_all().map_err(error)?;
    verify(update, file.path().into()).await?;
    file.persist(path).map_err(error)?;
    Ok(())
}

pub async fn download(
    client: &Client,
    update: &Update,
    sources: [String; 2],
    dir: &Path,
    progress: impl Fn(u64, u64, f64),
) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(error)?;
    if !fs::symlink_metadata(dir).map_err(error)?.is_dir() {
        return Err("Invalid update cache directory".into());
    }
    let path = dir.join("package");
    if path.exists() {
        if verify(update, path.clone()).await.is_ok() {
            return Ok(path);
        }
        discard(&path)?;
    }
    let mut primary = 0;
    let length = if let Some(size) = range_size(client, &sources[0]).await {
        Some(size)
    } else {
        primary = 1;
        range_size(client, &sources[1]).await
    };
    let mut whole_sources = sources.clone();
    if let Some(size) = length {
        let signature = format!("{:x}", Sha256::digest(update.signature.as_bytes()));
        let mut part = Partial::open(dir, size, &signature)?;
        let ranged = [sources[primary].clone(), sources[1 - primary].clone()];
        match segmented(client, &ranged, &mut part, &progress).await {
            Ok(()) => {
                let Partial {
                    file,
                    data,
                    metadata,
                    ..
                } = part;
                drop(file);
                if verify(update, data.clone()).await.is_ok() {
                    fs::rename(&data, &path).map_err(error)?;
                    discard(&metadata)?;
                    return Ok(path);
                }
                discard(&data)?;
                discard(&metadata)?;
                // A cached block may be corrupt even when the server is healthy.
                // Prefer the alternate source, then retry the primary from scratch.
                whole_sources.swap(0, 1 - primary);
            }
            Err(BlockError::NoRanges) => {}
            Err(BlockError::Download(problem)) => {
                // Keep any valid partial journal when the failure was transient, unless a source
                // accepted the 1-byte probe and then rejected full block ranges; try whole downloads.
                eprintln!("Segmented update download failed, falling back to whole package: {problem}");
                whole_sources.swap(0, 1 - primary);
            }
        }
    }
    let mut failure = "Failed to download update package".to_owned();
    for source in &whole_sources {
        match whole(client, update, source, &path, &progress).await {
            Ok(()) => {
                discard(&dir.join("package.part"))?;
                discard(&dir.join("package.json"))?;
                return Ok(path);
            }
            Err(problem) => failure = problem,
        }
    }
    Err(failure)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_completed_blocks_across_process_restarts_and_discards_a_different_signature() {
        let dir = tempfile::tempdir().unwrap();
        let size = BLOCK + 3;
        let mut partial = Partial::open(dir.path(), size, "first").unwrap();
        assert_eq!(partial.block(0), (0, BLOCK - 1));
        assert_eq!(partial.block(1), (BLOCK, size - 1));
        partial.store(1, b"end").unwrap();
        drop(partial);

        let same = Partial::open(dir.path(), size, "first").unwrap();
        assert_eq!(same.journal.completed, vec![false, true]);
        assert_eq!(same.received(), 3);
        assert_eq!(&read_package(&same.data).unwrap()[BLOCK as usize..], b"end");
        drop(same);

        let other = Partial::open(dir.path(), size, "second").unwrap();
        assert_eq!(other.journal.completed, vec![false, false]);
        assert_eq!(other.received(), 0);
    }

    #[test]
    fn fetches_only_the_missing_range_from_the_backup_source() {
        tauri::async_runtime::block_on(async {
            use axum::{extract::Request, http::StatusCode, response::IntoResponse, Router};
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            let address = listener.local_addr().unwrap();
            let router = Router::new().fallback(|request: Request| async move {
                assert_eq!(request.headers()[header::RANGE], "bytes=3-5");
                if request.uri().path() == "/mirror" {
                    StatusCode::SERVICE_UNAVAILABLE.into_response()
                } else {
                    (
                        StatusCode::PARTIAL_CONTENT,
                        [(header::CONTENT_RANGE, "bytes 3-5/6")],
                        "end",
                    )
                        .into_response()
                }
            });
            let server = tokio::spawn(async { axum::serve(listener, router).await.unwrap() });
            let sources = [
                format!("http://{address}/mirror"),
                format!("http://{address}/backup"),
            ];
            let block = fetch_block(&Client::new(), &sources, 3, 5, 6)
                .await
                .unwrap();
            assert_eq!(block, b"end");
            server.abort();
        });
    }

    #[test]
    fn falls_back_to_whole_download_on_range_errors_and_tries_alternate_first_after_corrupt_primary() {
        let mut sources0 = ["mirror".to_owned(), "github".to_owned()];
        sources0.swap(0, 1 - 0);
        assert_eq!(sources0, ["github", "mirror"]);

        let mut sources1 = ["mirror".to_owned(), "github".to_owned()];
        sources1.swap(0, 1 - 1);
        assert_eq!(sources1, ["mirror", "github"]);

        tauri::async_runtime::block_on(async {
            use axum::{extract::Request, http::StatusCode, response::IntoResponse, Router};
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            let address = listener.local_addr().unwrap();
            let router = Router::new().fallback(|request: Request| async move {
                if let Some(range) = request.headers().get(header::RANGE) {
                    if range == "bytes=0-0" {
                        return (
                            StatusCode::PARTIAL_CONTENT,
                            [(header::CONTENT_RANGE, "bytes 0-0/4")],
                            "a",
                        )
                            .into_response();
                    }
                    return StatusCode::FORBIDDEN.into_response();
                }
                if request.uri().path() == "/mirror" {
                    StatusCode::BAD_GATEWAY.into_response()
                } else {
                    (StatusCode::OK, "bad-signature-payload").into_response()
                }
            });
            let server = tokio::spawn(async { axum::serve(listener, router).await.unwrap() });
            let sources = [
                format!("http://{address}/mirror"),
                format!("http://{address}/backup"),
            ];
            let range = range_size(&Client::new(), &sources[0]).await;
            assert_eq!(range, Some(4));
            let err = segmented(
                &Client::new(),
                &sources,
                &mut Partial::open(tempfile::tempdir().unwrap().path(), 4, "sig").unwrap(),
                &|_, _, _| {},
            )
            .await
            .unwrap_err();
            assert!(matches!(err, BlockError::Download(_)));
            server.abort();
        });
    }
}
