use crate::language::Languages;
use std::path::Path;
use tauri::{AppHandle, Manager};
use windows::{
    core::{w, Interface, HSTRING, PWSTR},
    Win32::{
        Storage::EnhancedStorage::PKEY_Title,
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize,
                StructuredStorage::{PROPVARIANT, PROPVARIANT_0_0, PROPVARIANT_0_0_0},
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            Variant::VT_LPWSTR,
        },
        UI::Shell::{
            Common::{IObjectArray, IObjectCollection},
            DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW,
            PropertiesSystem::IPropertyStore,
            SetCurrentProcessExplicitAppUserModelID, ShellLink,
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
        let properties: IPropertyStore = link.cast()?;
        let mut caption = PROPVARIANT::default();
        // SetValue copies the string. Keep its HSTRING alive until the property store has committed it.
        caption.Anonymous.Anonymous = std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
            vt: VT_LPWSTR,
            Anonymous: PROPVARIANT_0_0_0 {
                pwszVal: PWSTR(title.as_ptr().cast_mut()),
            },
            ..Default::default()
        });
        properties.SetValue(&PKEY_Title, &caption)?;
        properties.Commit()?;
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
