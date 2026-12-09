use crate::{error, load_json, location, write_json, Paths};
use objc2::{
    exception, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, NSObjectProtocol},
    sel, ClassType, MainThreadMarker, MainThreadOnly,
};
use objc2_foundation::{NSObject, NSString, NSURL};
use objc2_web_kit::{WKWebViewConfiguration, WKWebsiteDataStore};
use std::{
    cell::OnceCell,
    fs, io,
    panic::AssertUnwindSafe,
    path::{Path, PathBuf},
};

thread_local! {
    static LIBRARY_STORE: OnceCell<Retained<WKWebsiteDataStore>> = const { OnceCell::new() };
}

type Result<T> = std::result::Result<T, String>;

fn directory_url(path: &Path) -> Result<Retained<NSURL>> {
    let path = path
        .to_str()
        .ok_or("The library directory is not a valid macOS path")?;
    Ok(NSURL::fileURLWithPath_isDirectory(
        &NSString::from_str(path),
        true,
    ))
}

fn path_in(url: Option<Retained<NSURL>>) -> Option<PathBuf> {
    url?.path()
        .map(|path| PathBuf::from(path.to_string()))
        .filter(|path| path.is_absolute())
}

fn copy_managed_store(root: &Path, mtm: MainThreadMarker, imported: bool) -> Result<()> {
    let managed = unsafe { WKWebsiteDataStore::defaultDataStore(mtm) };
    if !managed.respondsToSelector(sel!(_configuration)) {
        return Err("The earlier WKWebView profile cannot be copied on this macOS version".into());
    }
    // Earlier test builds used WebKit’s default data store. Read its directories before initializing
    // a WebView so WebKit can recover the copied database journals on its first open.
    let config: Retained<NSObject> = unsafe { msg_send![&managed, _configuration] };
    let general = if config.respondsToSelector(sel!(generalStorageDirectory)) {
        path_in(unsafe { msg_send![&config, generalStorageDirectory] })
    } else {
        None
    };
    let local = path_in(unsafe { msg_send![&config, _webStorageDirectory] });
    let indexed = path_in(unsafe { msg_send![&config, _indexedDBDatabaseDirectory] });
    let mut directories = [
        ("Default", general),
        ("LocalStorage", local),
        ("IndexedDB", indexed),
    ];
    let historical = dirs::home_dir()
        .map(|home| home.join("Library/WebKit/com.littleboylinlin.newworld.tauri/WebsiteData"));
    if let Some(historical) = historical.filter(|path| path.is_dir()) {
        for (name, source) in &mut directories {
            let earlier = historical.join(*name);
            if !source.as_ref().is_some_and(|path| path.is_dir()) && earlier.is_dir() {
                *source = Some(earlier);
            }
        }
    }
    if imported
        && !directories.iter().any(|(name, path)| {
            *name != "LocalStorage" && path.as_ref().is_some_and(|path| path.is_dir())
        })
    {
        return Err("The imported WKWebView database could not be located".into());
    }
    let parent = root.parent().ok_or("Invalid library profile directory")?;
    let stage = tempfile::tempdir_in(parent).map_err(error)?;
    for (name, source) in directories {
        if let Some(source) = source.filter(|path| path.is_dir()) {
            location::copy_tree(&source, &stage.path().join(name)).map_err(error)?;
        }
    }
    fs::rename(stage.path(), root).map_err(error)
}

fn library_directory(paths: &Paths, mtm: MainThreadMarker) -> Result<PathBuf> {
    let root = paths.native.join(location::WEB_DATA);
    let marker = paths.native.join(location::MARKER);
    let mut state = load_json(&marker);
    match fs::symlink_metadata(&root) {
        Ok(info) if info.is_dir() => {}
        Ok(_) => return Err("The WKWebView profile must be a directory".into()),
        Err(problem) if problem.kind() == io::ErrorKind::NotFound => {
            if state["status"] == "ready" {
                if state["localWebKitStorage"] == true {
                    return Err("The local WKWebView library directory is missing".into());
                }
                copy_managed_store(&root, mtm, state["importedSha256"].is_string())?;
            } else {
                fs::create_dir(&root).map_err(error)?;
            }
        }
        Err(problem) => return Err(error(problem)),
    }
    if state["status"] == "ready" && state["localWebKitStorage"] != true {
        state["localWebKitStorage"] = true.into();
        write_json(&marker, &state)?;
    }
    root.canonicalize().map_err(error)
}

fn make_store(paths: &Paths, mtm: MainThreadMarker) -> Result<Retained<WKWebsiteDataStore>> {
    let configuration = AnyClass::get(c"_WKWebsiteDataStoreConfiguration")
        .filter(|class| {
            class
                .instance_method(sel!(setGeneralStorageDirectory:))
                .is_some()
                && class
                    .instance_method(sel!(_setIndexedDBDatabaseDirectory:))
                    .is_some()
                && class
                    .instance_method(sel!(_setWebStorageDirectory:))
                    .is_some()
        })
        .ok_or("This version of WebKit cannot open the library directory")?;
    let store_class = WKWebsiteDataStore::class();
    let factory = store_class
        .class_method(sel!(_storeWithConfiguration:))
        .is_some();
    if !factory
        && store_class
            .instance_method(sel!(_initWithConfiguration:))
            .is_none()
    {
        return Err("This version of WebKit cannot initialize a library data store".into());
    }
    let root = library_directory(paths, mtm)?;
    let general = directory_url(&root.join("Default"))?;
    let local = directory_url(&root.join("LocalStorage"))?;
    let indexed = directory_url(&root.join("IndexedDB"))?;
    // These WebKit storage selectors let IndexedDB and preferences live in the chosen library
    // directory. All local windows share one data store. External webpages use separate stores.
    unsafe {
        let config: Retained<AnyObject> = msg_send![configuration, new];
        let _: () = msg_send![&config, setGeneralStorageDirectory: &*general];
        let _: () = msg_send![&config, _setWebStorageDirectory: &*local];
        let _: () = msg_send![&config, _setIndexedDBDatabaseDirectory: &*indexed];
        let store: Option<Retained<WKWebsiteDataStore>> = if factory {
            msg_send![store_class, _storeWithConfiguration: &*config]
        } else {
            msg_send![WKWebsiteDataStore::alloc(mtm), _initWithConfiguration: &*config]
        };
        store.ok_or_else(|| "WebKit could not open the selected library directory".into())
    }
}

pub fn configuration(
    paths: &Paths,
    mtm: MainThreadMarker,
) -> Result<Retained<WKWebViewConfiguration>> {
    // Match the WebKit profile along with the same main-thread ownership as the window.
    let config = unsafe { WKWebViewConfiguration::new(mtm) };
    LIBRARY_STORE.with(|current| {
        if current.get().is_none() {
            let store = exception::catch(AssertUnwindSafe(|| make_store(paths, mtm)))
                .map_err(|_| "WebKit rejected the selected library directory")??;
            current
                .set(store)
                .map_err(|_| "The library data store is already open")?;
        }
        unsafe { config.setWebsiteDataStore(current.get().ok_or("No library data store")?) };
        Ok(config)
    })
}
