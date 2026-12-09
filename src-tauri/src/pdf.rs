use crate::{error, language::Languages};
use serde_json::Value;
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

pub async fn save(window: &WebviewWindow, args: &[Value]) -> Result<Value, String> {
    let name = args
        .first()
        .and_then(Value::as_str)
        .filter(|name| name.chars().count() <= 130)
        .ok_or("Invalid PDF filename")?;
    let margin = args
        .get(1)
        .and_then(Value::as_f64)
        .filter(|margin| (0.0..=55.0).contains(margin))
        .ok_or("Invalid PDF page margin")?;
    let Some(path) = destination(window, name)? else {
        return Ok(Value::Null);
    };
    let parent = path.parent().ok_or("Invalid PDF destination")?;
    let output = tempfile::tempdir_in(parent).map_err(error)?;
    let temporary = output.path().join("edition.pdf");
    let (send, receive) = oneshot::channel();
    let file = temporary.clone();
    window
        .with_webview(move |webview| print(webview, &file, margin, send))
        .map_err(error)?;
    tokio::time::timeout(Duration::from_secs(90), receive)
        .await
        .map_err(error)?
        .map_err(error)??;
    let mut pdf = File::open(&temporary).map_err(error)?;
    let mut header = [0; 5];
    pdf.read_exact(&mut header).map_err(error)?;
    if &header != b"%PDF-" {
        return Err("The webview did not create a PDF".into());
    }
    drop(pdf);
    fs::rename(temporary, path).map_err(error)?;
    Ok(Value::Null)
}

fn destination(window: &WebviewWindow, name: &str) -> Result<Option<PathBuf>, String> {
    #[cfg(all(target_os = "macos", feature = "macos-benchmark"))]
    if crate::benchmark::enabled() {
        return Ok(Some(
            window
                .state::<crate::Paths>()
                .app_data
                .join("export-smoke.pdf"),
        ));
    }
    #[cfg(all(debug_assertions, feature = "native-smoke"))]
    if std::env::var_os("NEW_WORLD_TAURI_PDF_SMOKE").is_some()
        && std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA").is_some()
    {
        return Ok(Some(
            window
                .state::<crate::Paths>()
                .app_data
                .join("export-smoke.pdf"),
        ));
    }
    let lang = window.state::<Languages>();
    let name: String = name
        .chars()
        .map(|ch| {
            if ch.is_control() || "<>:\"/\\|?*".contains(ch) {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let name = name.trim_end_matches(['.', ' ']);
    let name = if name.is_empty() {
        lang.message("export.newWorldManuscript")
    } else {
        name.to_owned()
    };
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(window)
        .set_title(lang.message("main.savePdf"))
        .set_file_name(format!("{name}.pdf"))
        .add_filter("PDF", &["pdf"]);
    if let Some(documents) = dirs::document_dir() {
        dialog = dialog.set_directory(documents);
    }
    let Some(selection) = dialog.blocking_save_file() else {
        return Ok(None);
    };
    let mut path = selection.into_path().map_err(error)?;
    if path.extension().is_none() {
        path.set_extension("pdf");
    }
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
    {
        return Err("Invalid PDF filename".into());
    }
    Ok(Some(path))
}

#[cfg(windows)]
fn print(
    webview: tauri::webview::PlatformWebview,
    file: &Path,
    margin: f64,
    send: oneshot::Sender<Result<(), String>>,
) {
    use std::os::windows::ffi::OsStrExt;
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment6, ICoreWebView2_7},
        PrintToPdfCompletedHandler,
    };
    use windows_core::{Interface, PCWSTR};

    let result = (|| {
        let path: Vec<_> = file.as_os_str().encode_wide().chain([0]).collect();
        // Tauri runs this closure on the thread owning the WebView2 controller.
        unsafe {
            let printer = webview
                .controller()
                .CoreWebView2()?
                .cast::<ICoreWebView2_7>()?;
            let settings = webview
                .environment()
                .cast::<ICoreWebView2Environment6>()?
                .CreatePrintSettings()?;
            let mm = 1.0 / 25.4;
            settings.SetPageWidth(210.0 * mm)?;
            settings.SetPageHeight(297.0 * mm)?;
            settings.SetMarginTop(margin * mm)?;
            settings.SetMarginBottom(margin * mm)?;
            settings.SetMarginLeft(margin * mm)?;
            settings.SetMarginRight(margin * mm)?;
            settings.SetShouldPrintBackgrounds(false)?;
            settings.SetShouldPrintHeaderAndFooter(false)?;
            let callback = PrintToPdfCompletedHandler::create(Box::new(move |status, success| {
                let result = status.map_err(error).and_then(|()| {
                    success
                        .then_some(())
                        .ok_or("WebView2 PDF export failed".into())
                });
                let _ = send.send(result);
                Ok(())
            }));
            printer.PrintToPdf(PCWSTR(path.as_ptr()), &settings, &callback)
        }
    })();
    if let Err(problem) = result {
        eprintln!("WebView2 PDF export: {problem}");
    }
}

#[cfg(target_os = "macos")]
use macos::print;

#[cfg(target_os = "linux")]
#[path = "pdf/linux.rs"]
mod linux;
#[cfg(target_os = "linux")]
use linux::print;

#[cfg(target_os = "macos")]
mod macos {
    use super::{oneshot, Path};
    use objc2::{
        define_class, msg_send,
        rc::Retained,
        runtime::{Bool, ProtocolObject},
        sel, MainThreadMarker, MainThreadOnly,
    };
    use objc2_app_kit::{
        NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob, NSWindow,
    };
    use objc2_foundation::{NSObject, NSSize, NSString, NSURL};
    use objc2_web_kit::WKWebView;
    use std::ffi::c_void;

    struct PrintJob {
        send: oneshot::Sender<Result<(), String>>,
        _delegate: Retained<PrintDelegate>,
        _operation: Retained<NSPrintOperation>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        struct PrintDelegate;

        impl PrintDelegate {
            #[unsafe(method(printOperationDidRun:success:contextInfo:))]
            fn completed(&self, _operation: &NSPrintOperation, success: Bool, context: *mut c_void) {
                // AppKit calls this once after the named print operation ends.
                let job = unsafe { Box::from_raw(context.cast::<PrintJob>()) };
                let _ = job.send.send(success.as_bool().then_some(()).ok_or("WKWebView PDF export failed".into()));
            }
        }
    );

    pub(super) fn print(
        webview: tauri::webview::PlatformWebview,
        file: &Path,
        margin: f64,
        send: oneshot::Sender<Result<(), String>>,
    ) {
        let result = (|| -> Result<(), String> {
            let main = MainThreadMarker::new().ok_or("AppKit main thread is unavailable")?;
            let path = file.to_str().ok_or("Invalid PDF path")?;
            let url = NSURL::fileURLWithPath(&NSString::from_str(path));
            let info = NSPrintInfo::new();
            let mm = 72.0 / 25.4;
            info.setPaperSize(NSSize::new(210.0 * mm, 297.0 * mm));
            info.setTopMargin(margin * mm);
            info.setBottomMargin(margin * mm);
            info.setLeftMargin(margin * mm);
            info.setRightMargin(margin * mm);
            // These handles come from the current webview and are accessed on the AppKit thread.
            unsafe {
                let view = webview
                    .inner()
                    .cast::<WKWebView>()
                    .as_ref()
                    .ok_or("WKWebView is unavailable")?;
                let window = webview
                    .ns_window()
                    .cast::<NSWindow>()
                    .as_ref()
                    .ok_or("PDF window is unavailable")?;
                info.setJobDisposition(NSPrintSaveJob);
                info.dictionary()
                    .setObject_forKey(&url, ProtocolObject::from_ref(NSPrintJobSavingURL));
                let operation = view.printOperationWithPrintInfo(&info);
                operation.setShowsPrintPanel(false);
                operation.setShowsProgressPanel(false);
                // WKWebView requests pages from the main run loop while AppKit prints on a worker thread.
                operation.setCanSpawnSeparateThread(true);
                let delegate: Retained<PrintDelegate> =
                    msg_send![super(main.alloc::<PrintDelegate>().set_ivars(())), init];
                let job = Box::into_raw(Box::new(PrintJob {
                    send,
                    _delegate: delegate.clone(),
                    _operation: operation.clone(),
                }));
                operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                    window,
                    Some(&delegate),
                    Some(sel!(printOperationDidRun:success:contextInfo:)),
                    job.cast(),
                );
            }
            Ok(())
        })();
        if let Err(problem) = result {
            eprintln!("WKWebView PDF export: {problem}");
        }
    }
}
