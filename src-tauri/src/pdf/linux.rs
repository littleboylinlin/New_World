use super::{error, oneshot, Path};
use gtk::{
    glib::{self, ffi::gboolean, gobject_ffi},
    PageSetup, PaperSize, PrintSettings, Unit,
};
use std::{
    cell::{Cell, RefCell},
    ffi::{c_char, c_void, CStr},
    rc::Rc,
};
use webkit2gtk::{PrintOperation, PrintOperationExt, SettingsExt, WebViewExt};

// Gtk's Unix print backend API is separate from the gtk-rs bindings.
#[link(name = "gtk-3")]
unsafe extern "C" {
    fn gtk_enumerate_printers(
        visit: extern "C" fn(*mut c_void, *mut c_void) -> gboolean,
        data: *mut c_void,
        destroy: Option<extern "C" fn(*mut c_void)>,
        wait: gboolean,
    );
    fn gtk_printer_get_backend(printer: *mut c_void) -> *mut gobject_ffi::GTypeInstance;
    fn gtk_printer_get_name(printer: *mut c_void) -> *const c_char;
}

fn file_printer() -> Option<String> {
    extern "C" fn visit(printer: *mut c_void, data: *mut c_void) -> gboolean {
        // GTK calls the visitor synchronously on the main thread and owns these objects.
        unsafe {
            let backend = gtk_printer_get_backend(printer);
            let kind = gobject_ffi::g_type_name_from_instance(backend);
            let name = CStr::from_ptr(gtk_printer_get_name(printer));
            let printers = &mut *data.cast::<Vec<(String, bool)>>();
            let file = !kind.is_null() && CStr::from_ptr(kind) == c"GtkPrintBackendFile";
            if let Ok(name) = name.to_str() {
                printers.push((name.to_owned(), file));
            }
        }
        0
    }
    let mut printers: Vec<(String, bool)> = Vec::new();
    unsafe { gtk_enumerate_printers(visit, (&mut printers as *mut Vec<_>).cast(), None, 1) };
    let (name, _) = printers.iter().find(|(_, file)| *file)?;
    (printers.iter().filter(|(other, _)| other == name).count() == 1).then(|| name.clone())
}

pub(super) fn print(
    webview: tauri::webview::PlatformWebview,
    file: &Path,
    margin: f64,
    send: oneshot::Sender<Result<(), String>>,
) {
    let target = (|| -> Result<PrintSettings, String> {
        let uri = glib::filename_to_uri(file, None).map_err(error)?;
        let printer = file_printer().ok_or("GTK's print-to-file backend is unavailable")?;
        let settings = PrintSettings::new();
        settings.set_printer(&printer);
        settings.set("output-file-format", Some("pdf"));
        settings.set("output-uri", Some(&uri));
        Ok(settings)
    })();
    let settings = match target {
        Ok(settings) => settings,
        Err(problem) => {
            let _ = send.send(Err(problem));
            return;
        }
    };

    let size = PaperSize::new(Some("iso_a4"));
    settings.set_paper_size(&size);
    let page = PageSetup::new();
    page.set_paper_size(&size);
    page.set_top_margin(margin, Unit::Mm);
    page.set_bottom_margin(margin, Unit::Mm);
    page.set_left_margin(margin, Unit::Mm);
    page.set_right_margin(margin, Unit::Mm);

    let webview = webview.inner();
    let view_settings = webview.settings();
    let backgrounds = view_settings
        .as_ref()
        .map(SettingsExt::is_print_backgrounds);
    if let Some(settings) = view_settings.as_ref() {
        settings.set_print_backgrounds(false);
    }
    let operation = PrintOperation::new(&webview);
    operation.set_print_settings(&settings);
    operation.set_page_setup(&page);
    let failure = Rc::new(RefCell::new(None));
    let failed = failure.clone();
    operation.connect_failed(move |_, problem| *failed.borrow_mut() = Some(error(problem)));
    let send = Cell::new(Some(send));
    operation.connect_finished(move |_| {
        if let (Some(settings), Some(backgrounds)) = (&view_settings, backgrounds) {
            settings.set_print_backgrounds(backgrounds);
        }
        if let Some(send) = send.take() {
            let _ = send.send(failure.borrow_mut().take().map_or(Ok(()), Err));
        }
    });
    operation.print();
}
