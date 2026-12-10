use crate::{error, language::Languages};
use std::{
    ffi::OsString,
    fs,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    ptr,
};
use tauri::{AppHandle, Manager};
use windows::{
    core::{w, Interface, HSTRING},
    Win32::{
        Foundation::PROPERTYKEY,
        Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_Title},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
                StructuredStorage::{PROPVARIANT, PROPVARIANT_0_0, PROPVARIANT_0_0_0},
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ, STGM_READWRITE,
            },
            Variant::VT_LPWSTR,
        },
        UI::Shell::{
            Common::{IObjectArray, IObjectCollection},
            DestinationList, EnumerableObjectCollection, FOLDERID_Programs, ICustomDestinationList,
            IShellLinkW,
            PropertiesSystem::IPropertyStore,
            SHGetKnownFolderPath, SHStrDupW, SetCurrentProcessExplicitAppUserModelID, ShellLink,
            KF_FLAG_DEFAULT, SLGP_RAWPATH,
        },
    },
};

struct ComApartment;

impl ComApartment {
    fn initialize() -> windows::core::Result<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        }
        Ok(Self)
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn set_link_property(
    link: &IShellLinkW,
    key: &PROPERTYKEY,
    value: &HSTRING,
) -> windows::core::Result<()> {
    // PROPVARIANT owns the string allocated by SHStrDupW.
    unsafe {
        let properties: IPropertyStore = link.cast()?;
        let mut text = PROPVARIANT::default();
        text.Anonymous.Anonymous = std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
            vt: VT_LPWSTR,
            Anonymous: PROPVARIANT_0_0_0 {
                pwszVal: SHStrDupW(value)?,
            },
            ..Default::default()
        });
        properties.SetValue(key, &text)?;
        properties.Commit()
    }
}

fn start_menu() -> windows::core::Result<PathBuf> {
    // SHGetKnownFolderPath allocates a null-terminated path with the COM allocator.
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_Programs, KF_FLAG_DEFAULT, None)?;
        let folder = OsString::from_wide(path.as_wide());
        CoTaskMemFree(Some(path.0.cast()));
        Ok(folder.into())
    }
}

fn canonical_link_path(buffer: &[u16]) -> Option<PathBuf> {
    let end = buffer.iter().position(|value| *value == 0)?;
    (end > 0)
        .then(|| OsString::from_wide(&buffer[..end]))
        .and_then(|path| fs::canonicalize(path).ok())
}

pub fn handoff_shortcuts(old: &Path, new: &Path, app_id: &str) -> Result<(), String> {
    let _apartment = ComApartment::initialize().map_err(error)?;
    let previous = fs::canonicalize(old).map_err(error)?;
    let target = HSTRING::from(new.as_os_str());
    let app_id = HSTRING::from(app_id);
    let programs = start_menu().map_err(error)?;
    for folder in dirs::desktop_dir().into_iter().chain([programs]) {
        let file = folder.join("New World.lnk");
        match fs::symlink_metadata(&file) {
            Ok(info) if info.is_file() => {}
            Err(problem) if problem.kind() == std::io::ErrorKind::NotFound => continue,
            Err(problem) => return Err(error(problem)),
            _ => continue,
        }
        // Edit the existing shell link without changing its folder, arguments, or custom icon.
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(error)?;
            let storage: IPersistFile = link.cast().map_err(error)?;
            storage
                .Load(&HSTRING::from(file.as_os_str()), STGM_READ)
                .map_err(error)?;
            let mut name = vec![0; 32768];
            link.GetPath(&mut name, ptr::null_mut(), SLGP_RAWPATH.0 as u32)
                .map_err(error)?;
            if canonical_link_path(&name).as_ref() != Some(&previous) {
                name.fill(0);
                link.GetPath(&mut name, ptr::null_mut(), 0).map_err(error)?;
                if canonical_link_path(&name).as_ref() != Some(&previous) {
                    continue;
                }
            }
            let mut icon = 0;
            name.fill(0);
            let replace_icon = link.GetIconLocation(&mut name, &mut icon).is_ok()
                && canonical_link_path(&name).as_ref() == Some(&previous);
            let staged = tempfile::tempdir_in(&folder).map_err(error)?;
            let copy = staged.path().join("New World.lnk");
            fs::copy(&file, &copy).map_err(error)?;
            let copy_name = HSTRING::from(copy.as_os_str());
            // Commit shell properties on a writable copy before replacing the original link.
            storage.Load(&copy_name, STGM_READWRITE).map_err(error)?;
            if replace_icon {
                link.SetIconLocation(&target, icon).map_err(error)?;
            }
            link.SetPath(&target).map_err(error)?;
            set_link_property(&link, &PKEY_AppUserModel_ID, &app_id).map_err(error)?;
            storage.Save(&copy_name, true).map_err(error)?;
            drop(storage);
            drop(link);
            fs::rename(copy, &file).map_err(error)?;
        }
    }
    Ok(())
}

fn set_task(
    app_id: &HSTRING,
    exe: &Path,
    title: &str,
    description: &str,
) -> windows::core::Result<()> {
    let _apartment = ComApartment::initialize()?;
    let path = HSTRING::from(exe.as_os_str());
    let title = HSTRING::from(title);
    let description = HSTRING::from(description);
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(&path)?;
        link.SetArguments(w!("--quick-note"))?;
        link.SetDescription(&description)?;
        link.SetIconLocation(&path, 0)?;
        set_link_property(&link, &PKEY_Title, &title)?;
        let tasks: IObjectCollection =
            CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
        tasks.AddObject(&link)?;
        let tasks: IObjectArray = tasks.cast()?;
        let destinations: ICustomDestinationList =
            CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
        destinations.SetAppID(app_id)?;
        let mut slots = 0;
        let _: IObjectArray = destinations.BeginList(&mut slots)?;
        let result = destinations
            .AddUserTasks(&tasks)
            .and_then(|_| destinations.CommitList());
        if result.is_err() {
            let _ = destinations.AbortList();
        }
        result
    }
}

pub fn refresh_task(app: &AppHandle) {
    let app_id = HSTRING::from(app.config().identifier.as_str());
    if let Err(problem) = unsafe { SetCurrentProcessExplicitAppUserModelID(&app_id) } {
        eprintln!("New World taskbar identifier: {problem}");
        return;
    }
    let lang = app.state::<Languages>();
    let title = lang.message("capture.title");
    let description = lang.message("ideas.shortcutHint");
    if let Ok(exe) = std::env::current_exe() {
        std::thread::spawn(move || {
            if let Err(problem) = set_task(&app_id, &exe, &title, &description) {
                eprintln!("New World taskbar quick note: {problem}");
            }
        });
    }
}
