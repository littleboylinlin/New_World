mod bdict;

use crate::{error, language::Languages, write_atomic, write_json, Paths};
use hunspell_rs::{CheckResult, Hunspell};
use md5::{Digest, Md5};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex, OnceLock,
    },
    time::Duration,
};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_http::reqwest::{redirect::Policy, Client};
use tokio::sync::oneshot;

type Result<T> = std::result::Result<T, String>;
type Catalog = BTreeMap<String, Vec<String>>;
type Job = Box<dyn FnOnce(&mut Dictionaries) + Send>;

const BUNDLED: [(&str, &str, &[u8]); 2] = [
    (
        "en-US",
        "en-US-10-2.bdic",
        include_bytes!("../../desktop/dictionaries/en-US-10-2.bdic"),
    ),
    (
        "en-GB",
        "en-GB-10-2.bdic",
        include_bytes!("../../desktop/dictionaries/en-GB-10-2.bdic"),
    ),
];
const CHECKSUM: &str = "checksum_v1 = ";

fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        #[derive(serde::Deserialize)]
        struct Files {
            files: Catalog,
        }
        serde_json::from_str::<Files>(include_str!("../../desktop/dictionaries/catalog.json"))
            .expect("Bundled dictionary catalog is valid")
            .files
    })
}

fn dictionary_file(name: &str) -> Result<(&'static str, &'static str)> {
    catalog()
        .iter()
        .find_map(|(language, files)| {
            files
                .iter()
                .find(|file| file.eq_ignore_ascii_case(name))
                .map(|file| (language.as_str(), file.as_str()))
        })
        .ok_or_else(|| "name".into())
}

fn is_bundled(language: &str) -> bool {
    BUNDLED.iter().any(|(item, _, _)| *item == language)
}

fn remove_file(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(problem) if problem.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err("locked".into()),
    }
}

fn read_file(path: &Path) -> Result<Vec<u8>> {
    let file = File::open(path).map_err(error)?;
    let mut bytes = Vec::new();
    file.take((bdict::MAX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    if bytes.len() > bdict::MAX_BYTES {
        return Err("size".into());
    }
    Ok(bytes)
}

fn dictionary_engine(bytes: &[u8]) -> Result<Hunspell> {
    let (aff, dic) = bdict::expand(bytes)?;
    let scratch = tempfile::tempdir().map_err(error)?;
    let dir = fs::canonicalize(scratch.path()).map_err(error)?;
    let aff_path = dir.join("rules.aff");
    let dic_path = dir.join("words.dic");
    fs::write(&aff_path, aff).map_err(error)?;
    fs::write(&dic_path, dic).map_err(error)?;
    Ok(Hunspell::new(
        aff_path.to_str().ok_or("format")?,
        dic_path.to_str().ok_or("format")?,
    ))
}

fn valid_word(word: &str) -> bool {
    !word.is_empty()
        && word.len() <= 128
        && !word.contains('\0')
        && !word.chars().any(char::is_whitespace)
}

fn personal_words(file: &Path) -> Option<BTreeSet<String>> {
    let bytes = read_file(file).ok()?;
    let contents = std::str::from_utf8(&bytes).ok()?;
    let words = match contents.rsplit_once(CHECKSUM) {
        Some((words, sum))
            if format!("{:x}", Md5::digest(words.as_bytes())).eq_ignore_ascii_case(sum.trim()) =>
        {
            words
        }
        Some(_) => return None,
        None => contents,
    };
    Some(
        words
            .lines()
            .map(|word| word.trim_matches(|part: char| part.is_ascii_whitespace()))
            .filter(|word| !word.is_empty() && !word.contains('\0'))
            .map(str::to_owned)
            .collect(),
    )
}

struct Dictionaries {
    profile: PathBuf,
    engines: BTreeMap<String, Hunspell>,
    loaded: bool,
    learning: BTreeSet<String>,
    removed: BTreeSet<String>,
}

impl Dictionaries {
    fn new(profile: PathBuf) -> Self {
        let mut dictionaries = Self {
            profile,
            engines: BTreeMap::new(),
            loaded: false,
            learning: BTreeSet::new(),
            removed: BTreeSet::new(),
        };
        let folder = dictionaries.folder();
        let removed = crate::load_json(&folder.join(".removed.json"));
        dictionaries.removed = removed
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|language| !is_bundled(language) && catalog().contains_key(*language))
            .map(str::to_owned)
            .collect();
        let _ = fs::create_dir_all(&folder);
        for (language, file, bytes) in BUNDLED {
            let target = folder.join(file);
            if !target.exists() {
                if let Err(problem) = write_atomic(&target, bytes) {
                    eprintln!("New World dictionary {language}: {problem}");
                }
            }
        }
        dictionaries.clear_removed();
        dictionaries.learning = personal_words(&dictionaries.profile.join("Custom Dictionary.txt"))
            .or_else(|| personal_words(&dictionaries.profile.join("Custom Dictionary.txt.backup")))
            .unwrap_or_default();
        dictionaries
    }

    fn folder(&self) -> PathBuf {
        self.profile.join("Dictionaries")
    }

    fn available_files(&self) -> Vec<(&'static str, PathBuf)> {
        let folder = self.folder();
        catalog()
            .iter()
            .filter_map(|(language, files)| {
                if is_bundled(language) || self.removed.contains(language) {
                    return None;
                }
                files
                    .iter()
                    .rev()
                    .map(|file| folder.join(file))
                    .find(|path| path.is_file())
                    .map(|path| (language.as_str(), path))
            })
            .collect()
    }

    fn state(&self) -> Value {
        json!({ "supported": true, "bundled": ["en-US", "en-GB"],
            "added": self.available_files().into_iter().map(|(language, _)| language).collect::<Vec<_>>(),
        })
    }

    fn result(&self, added: Vec<String>, problem: Option<String>, insecure: bool) -> Value {
        json!({ "state": self.state(), "added": added, "error": problem, "insecure": insecure })
    }

    fn load_engines(&mut self) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        for (language, file, packaged) in BUNDLED {
            let native =
                read_file(&self.folder().join(file)).and_then(|bytes| dictionary_engine(&bytes));
            if let Ok(engine) = native.or_else(|_| dictionary_engine(packaged)) {
                self.engines.insert(language.into(), engine);
            }
        }
        for (language, file) in self.available_files() {
            if let Ok(engine) = read_file(&file).and_then(|bytes| dictionary_engine(&bytes)) {
                self.engines.insert(language.into(), engine);
            }
        }
    }

    fn add(&mut self, name: &str, bytes: &[u8]) -> Result<String> {
        let (language, file) = dictionary_file(name)?;
        if is_bundled(language) {
            return Err("bundled".into());
        }
        if bytes.len() > bdict::MAX_BYTES {
            return Err("size".into());
        }
        let engine = dictionary_engine(bytes)?;
        let folder = self.folder();
        write_atomic(&folder.join(file), bytes).map_err(|_| "locked".to_owned())?;
        let cleanup = catalog()[language]
            .iter()
            .filter(|old| *old != file)
            .try_for_each(|old| remove_file(&folder.join(old)));
        self.removed.remove(language);
        self.save_removed()?;
        if self.loaded {
            if cleanup.is_ok() {
                self.engines.insert(language.into(), engine);
            } else {
                self.loaded = false;
                self.engines.clear();
            }
        }
        cleanup?;
        Ok(language.into())
    }

    fn save_removed(&self) -> Result<()> {
        let target = self.folder().join(".removed.json");
        if self.removed.is_empty() {
            remove_file(&target)
        } else {
            write_json(&target, &json!(self.removed))
        }
    }

    fn clear_removed(&mut self) {
        let folder = self.folder();
        self.removed.retain(|language| {
            catalog()[language]
                .iter()
                .map(|file| remove_file(&folder.join(file)))
                .collect::<Result<Vec<_>>>()
                .is_err()
        });
        let _ = self.save_removed();
    }

    fn remove(&mut self, language: &str) -> Result<Value> {
        if is_bundled(language) || !catalog().contains_key(language) {
            return Err("bundled".into());
        }
        self.removed.insert(language.into());
        self.save_removed()?;
        self.engines.remove(language);
        self.clear_removed();
        Ok(self.state())
    }

    fn learn(&mut self, word: &str) -> Result<()> {
        if !valid_word(word) {
            return Err("Invalid spelling word".into());
        }
        if self.learning.contains(word) {
            return Ok(());
        }
        let mut next = self.learning.clone();
        next.insert(word.into());
        let path = self.profile.join("Custom Dictionary.txt");
        if personal_words(&path).is_some() {
            write_atomic(
                &self.profile.join("Custom Dictionary.txt.backup"),
                &read_file(&path)?,
            )?;
        }
        let text = next
            .iter()
            .map(|word| format!("{word}\n"))
            .collect::<String>();
        let sum = format!("{:x}", Md5::digest(text.as_bytes()));
        write_atomic(&path, format!("{text}{CHECKSUM}{sum}").as_bytes())?;
        self.learning = next;
        Ok(())
    }

    fn known(&self, word: &str) -> bool {
        self.learning.contains(word)
            || self
                .engines
                .values()
                .any(|engine| engine.check(word) == CheckResult::FoundInDictionary)
    }
}

#[derive(Default)]
pub struct Spelling {
    worker: Mutex<Option<mpsc::Sender<Job>>>,
    downloading: AtomicBool,
}

impl Spelling {
    async fn run<T: Send + 'static>(
        window: &WebviewWindow,
        task: impl FnOnce(&mut Dictionaries) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (send, receive) = oneshot::channel();
        let state = window.state::<Self>();
        {
            let mut worker = state.worker.lock().map_err(error)?;
            if worker.is_none() {
                let (tasks, receive) = mpsc::channel::<Job>();
                let profile = window.state::<Paths>().native.clone();
                std::thread::Builder::new()
                    .name("New World spelling".into())
                    .spawn(move || {
                        let mut dictionaries = Dictionaries::new(profile);
                        for task in receive {
                            task(&mut dictionaries);
                        }
                    })
                    .map_err(error)?;
                *worker = Some(tasks);
            }
            worker
                .as_ref()
                .ok_or("The spelling service is unavailable")?
                .send(Box::new(move |store| {
                    let _ = send.send(task(store));
                }))
                .map_err(|_| "The spelling service stopped".to_owned())?;
        }
        receive.await.map_err(error)?
    }
}

fn download_name(input: &str) -> Result<(Url, String)> {
    if input.len() > 2048 {
        return Err("link".into());
    }
    let url = Url::parse(input.trim()).map_err(|_| "link")?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return Err("link".into());
    }
    let name = url
        .path_segments()
        .and_then(|parts| parts.last())
        .unwrap_or_default();
    let file = percent_encoding::percent_decode_str(name)
        .decode_utf8()
        .map_err(|_| "link")?
        .into_owned();
    dictionary_file(&file)?;
    Ok((url, file))
}

async fn fetch_dictionary(input: &str) -> Result<(String, Vec<u8>, bool)> {
    let (url, name) = download_name(input)?;
    let client = Client::builder()
        .timeout(Duration::from_secs(60))
        .redirect(Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() > 10
                || !matches!(url.scheme(), "http" | "https")
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return attempt.error("Invalid dictionary redirect");
            }
            attempt.follow()
        }))
        .build()
        .map_err(|_| "download")?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|_| "download")?
        .error_for_status()
        .map_err(|_| "download")?;
    if response
        .content_length()
        .is_some_and(|length| length > bdict::MAX_BYTES as u64)
    {
        return Err("size".into());
    }
    let insecure = response.url().scheme() == "http";
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "download")? {
        if bytes.len() + chunk.len() > bdict::MAX_BYTES {
            return Err("size".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((name, bytes, insecure))
}

async fn import(window: &WebviewWindow) -> Result<Value> {
    let lang = window.state::<Languages>();
    let (send, receive) = oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(window)
        .set_title(lang.message("spelling.importTitle"))
        .add_filter(lang.message("spelling.dictionaryFiles"), &["bdic"])
        .pick_files(move |files| {
            let _ = send.send(files.unwrap_or_default());
        });
    let files = receive.await.map_err(error)?;
    Spelling::run(window, move |store| {
        let mut added = Vec::new();
        for file in files {
            let result = file.into_path().map_err(error).and_then(|file| {
                let name = file
                    .file_name()
                    .and_then(|name| name.to_str())
                    .ok_or("name")?;
                store.add(name, &read_file(&file)?)
            });
            match result {
                Ok(language) => added.push(language),
                Err(problem) => return Ok(store.result(added, Some(problem), false)),
            }
        }
        Ok(store.result(added, None, false))
    })
    .await
}

struct DownloadGuard<'a>(&'a AtomicBool);
impl Drop for DownloadGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

async fn download(window: &WebviewWindow, input: &str) -> Result<Value> {
    let state = window.state::<Spelling>();
    if state.downloading.swap(true, Ordering::Acquire) {
        return Spelling::run(window, |store| {
            Ok(store.result(vec![], Some("busy".into()), false))
        })
        .await;
    }
    let _guard = DownloadGuard(&state.downloading);
    let data = fetch_dictionary(input).await;
    Spelling::run(window, move |store| {
        Ok(match data {
            Ok((name, bytes, insecure)) => match store.add(&name, &bytes) {
                Ok(language) => store.result(vec![language], None, insecure),
                Err(problem) => store.result(vec![], Some(problem), false),
            },
            Err(problem) => store.result(vec![], Some(problem), false),
        })
    })
    .await
}

async fn menu(window: &WebviewWindow, request: &Value) -> Result<Value> {
    let ticket = request["ticket"]
        .as_str()
        .and_then(|id| uuid::Uuid::parse_str(id).ok())
        .ok_or("Invalid spelling request")?;
    let word = request["word"].as_str().ok_or("Missing spelling word")?;
    if !valid_word(word) {
        return Err("Invalid spelling word".into());
    }
    let position = tauri::LogicalPosition::new(
        request["x"].as_f64().ok_or("Invalid menu position")?,
        request["y"].as_f64().ok_or("Invalid menu position")?,
    );
    let word = word.to_owned();
    let changes = Spelling::run(window, move |store| {
        store.load_engines();
        let mut options = Vec::new();
        if !store.known(&word) {
            for language in ["en-US", "en-GB"].into_iter().chain(
                store
                    .engines
                    .keys()
                    .map(String::as_str)
                    .filter(|language| !is_bundled(language)),
            ) {
                if let Some(engine) = store.engines.get(language) {
                    for correction in engine.suggest(&word) {
                        if options.len() < 6 && !options.contains(&correction) {
                            options.push(correction);
                        }
                    }
                }
            }
        }
        Ok(options)
    })
    .await?;
    let language = window.state::<Languages>();
    let menu = Menu::new(window).map_err(error)?;
    for item in &changes {
        menu.append(
            &MenuItem::with_id(
                window,
                format!("spelling:{ticket}:replace:{item}"),
                item,
                true,
                None::<&str>,
            )
            .map_err(error)?,
        )
        .map_err(error)?;
    }
    if changes.is_empty() {
        menu.append(
            &MenuItem::new(
                window,
                language.message("spelling.noSuggestions"),
                false,
                None::<&str>,
            )
            .map_err(error)?,
        )
        .map_err(error)?;
    }
    menu.append(
        &MenuItem::with_id(
            window,
            format!("spelling:{ticket}:learn"),
            language.message("spelling.addToDictionary"),
            true,
            None::<&str>,
        )
        .map_err(error)?,
    )
    .map_err(error)?;
    menu.append_items(&[
        &PredefinedMenuItem::separator(window).map_err(error)?,
        &PredefinedMenuItem::cut(window, Some(&language.message("main.cut"))).map_err(error)?,
        &PredefinedMenuItem::copy(window, Some(&language.message("main.copy"))).map_err(error)?,
        &PredefinedMenuItem::paste(window, Some(&language.message("main.paste"))).map_err(error)?,
        &PredefinedMenuItem::select_all(window, Some(&language.message("common.selectAll")))
            .map_err(error)?,
    ])
    .map_err(error)?;
    window.popup_menu_at(&menu, position).map_err(error)?;
    Ok(Value::Null)
}

pub fn menu_event(app: &AppHandle, event: &tauri::menu::MenuEvent) {
    if let Some((ticket, action)) = event
        .id()
        .as_ref()
        .strip_prefix("spelling:")
        .and_then(|id| id.split_once(':'))
    {
        let choice = if action == "learn" {
            json!({ "ticket": ticket })
        } else if let Some(word) = action.strip_prefix("replace:") {
            json!({ "ticket": ticket, "suggestion": word })
        } else {
            return;
        };
        let _ = app.emit_to("main", "new-world:spelling-choice", choice);
    }
}

pub async fn call(window: &WebviewWindow, method: &str, value: &Value) -> Result<Value> {
    let changed = |result: Value| {
        let _ = window.emit_to("main", "new-world:spelling-changed", ());
        result
    };
    match method {
        "getSpellingDictionaries" => Spelling::run(window, |store| Ok(store.state())).await,
        "importSpellingDictionaries" => import(window).await.map(changed),
        "downloadSpellingDictionary" => {
            download(window, value.as_str().ok_or("Invalid dictionary link")?)
                .await
                .map(changed)
        }
        "removeSpellingDictionary" => {
            let name = value
                .as_str()
                .ok_or("Invalid dictionary language")?
                .to_owned();
            Spelling::run(window, move |store| store.remove(&name))
                .await
                .map(changed)
        }
        "checkSpellingWords" => {
            let words = value
                .as_array()
                .filter(|words| words.len() <= 1024)
                .ok_or("Invalid spelling words")?
                .iter()
                .filter_map(Value::as_str)
                .filter(|word| valid_word(word))
                .map(str::to_owned)
                .collect::<Vec<_>>();
            Spelling::run(window, move |store| {
                store.load_engines();
                Ok(json!(words
                    .into_iter()
                    .filter(|word| !store.known(word))
                    .collect::<Vec<_>>()))
            })
            .await
        }
        "learnSpellingWord" => {
            let word = value.as_str().ok_or("Invalid spelling word")?.to_owned();
            Spelling::run(window, move |store| store.learn(&word).map(|_| Value::Null))
                .await
                .map(changed)
        }
        "chooseSpellingSuggestion" => menu(window, value).await,
        _ => Err("Invalid spelling request".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_inflections_british_spelling_and_suggestions() {
        let american = dictionary_engine(BUNDLED[0].2).unwrap();
        let british = dictionary_engine(BUNDLED[1].2).unwrap();
        assert_eq!(
            american.check("adventuring"),
            CheckResult::FoundInDictionary
        );
        assert_eq!(american.check("color"), CheckResult::FoundInDictionary);
        assert_eq!(british.check("colour"), CheckResult::FoundInDictionary);
        assert_eq!(american.check("zqplk"), CheckResult::MissingInDictionary);
        assert!(american.suggest("teh").iter().any(|word| word == "the"));
    }

    #[test]
    fn respects_existing_files_and_removal_state() {
        let profile = tempfile::tempdir().unwrap();
        let mut store = Dictionaries::new(profile.path().to_owned());
        let bytes = BUNDLED[0].2;
        assert!(matches!(store.add("fr-fr-3-0.bdic", bytes), Ok(language) if language == "fr-FR"));
        assert!(store.folder().join("fr-FR-3-0.bdic").exists());
        assert!(
            matches!(store.add("en-US-10-2.bdic", bytes), Err(problem) if problem == "bundled")
        );
        assert!(
            matches!(store.add("de-DE-3-0.bdic", &bytes[..100]), Err(problem) if problem == "format")
        );
        assert_eq!(store.remove("fr-FR").unwrap()["added"], json!([]));
        store.learn("NewWorldWord").unwrap();
        assert!(Dictionaries::new(profile.path().to_owned()).known("NewWorldWord"));
    }
}
