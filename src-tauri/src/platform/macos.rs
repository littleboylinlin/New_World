use crate::{capture, language::Languages};
use objc2::{
    define_class, ffi, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, Imp, NSObjectProtocol, Sel},
    sel, DefinedClass, MainThreadMarker, MainThreadOnly,
};
use objc2_app_kit::{NSApplication, NSMenu, NSMenuItem};
use objc2_foundation::{NSObject, NSString};
use std::{cell::RefCell, ptr};
use tauri::{AppHandle, Manager};

pub mod reminders;
pub mod spelling;
pub mod storage;

const ITEMS: [(&str, &str); 3] = [
    ("capture.title", "tray-capture"),
    ("shelf.newNovel", "tray-novel"),
    ("ideas.title", "tray-ideas"),
];

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = AppHandle]
    struct DockActions;

    impl DockActions {
        #[unsafe(method(performDockAction:))]
        fn perform_dock_action(&self, item: &NSMenuItem) {
            if let Some((_, action)) = ITEMS.get(item.tag() as usize) {
                capture::menu_action(self.ivars(), action);
            }
        }
    }
);

struct DockMenu {
    menu: Retained<NSMenu>,
    _actions: Retained<DockActions>,
}

thread_local! {
    static DOCK_MENU: RefCell<Option<DockMenu>> = const { RefCell::new(None) };
}

unsafe extern "C-unwind" fn application_dock_menu(
    _delegate: *mut AnyObject,
    _selector: Sel,
    _application: *mut NSApplication,
) -> *mut NSMenu {
    DOCK_MENU
        .with_borrow(|dock| dock.as_ref().map(|dock| dock.menu.clone()))
        .map_or(ptr::null_mut(), Retained::autorelease_return)
}

fn set_dock_menu(app: AppHandle, main: MainThreadMarker) {
    let application = NSApplication::sharedApplication(main);
    let Some(delegate) = application.delegate() else {
        return;
    };
    let selector = sel!(applicationDockMenu:);
    if !delegate.respondsToSelector(selector) {
        // Add AppKit's optional Dock callback while retaining Tao's existing application delegate.
        let object: &AnyObject = (*delegate).as_ref();
        let class = ptr::from_ref::<AnyClass>(object.class()).cast_mut();
        let callback = application_dock_menu
            as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut NSApplication) -> *mut NSMenu;
        let imp = unsafe { std::mem::transmute::<_, Imp>(callback) };
        if !unsafe { ffi::class_addMethod(class, selector, imp, c"@@:@".as_ptr()) }.as_bool() {
            return;
        }
        application.setDelegate(Some(&delegate));
    }

    let language = app.state::<Languages>();
    let labels = ITEMS.map(|(key, _)| NSString::from_str(&language.message(key)));
    let empty = NSString::from_str("");
    let menu = NSMenu::initWithTitle(main.alloc(), &empty);
    menu.setAutoenablesItems(false);
    let actions: Retained<DockActions> =
        unsafe { msg_send![super(main.alloc::<DockActions>().set_ivars(app)), init] };
    for (index, label) in labels.iter().enumerate() {
        // The menu retains its items and DockMenu retains their (weak) target.
        let item = unsafe {
            NSMenuItem::initWithTitle_action_keyEquivalent(
                main.alloc(),
                label,
                Some(sel!(performDockAction:)),
                &empty,
            )
        };
        item.setTag(index as isize);
        unsafe { item.setTarget(Some(&actions)) };
        menu.addItem(&item);
    }
    DOCK_MENU.with_borrow_mut(|dock| {
        *dock = Some(DockMenu {
            menu,
            _actions: actions,
        })
    });
}

pub fn refresh_dock(app: &AppHandle) -> tauri::Result<()> {
    let handle = app.clone();
    if let Some(main) = MainThreadMarker::new() {
        set_dock_menu(handle, main);
        Ok(())
    } else {
        app.run_on_main_thread(move || {
            if let Some(main) = MainThreadMarker::new() {
                set_dock_menu(handle, main);
            }
        })
    }
}
