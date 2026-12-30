use serde_json::Value;
use tauri::Webview;

pub fn enabled() -> bool {
    std::env::var_os("NEW_WORLD_MACOS_BENCHMARK").is_some()
        && std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA").is_some()
}

pub fn phase(name: &str) {
    if enabled() {
        println!(
            "New World benchmark {}",
            serde_json::json!({ "stage": "native", "phase": name })
        );
    }
}

pub fn run(webview: &Webview) {
    if enabled() && webview.label() == "main" {
        phase("documentLoaded");
        let probe = include_str!("../../tests/tauri/macos-benchmark-page.js");
        let reader =
            include_str!("../../tests/tauri/reader-timings.mjs").trim_start_matches("export ");
        let print = include_str!("../../tests/tauri/print-probe.js").trim_start_matches("export ");
        let _ = webview.eval(format!(
            "({probe})(value => window.__TAURI_INTERNALS__.invoke('desktop_call', {{ method: 'benchmarkSample', args: [value] }}), ({print}), ({reader}))"
        ));
    }
}

pub fn sample(value: &Value) -> Result<Value, String> {
    if !enabled() {
        return Err("The desktop benchmark is disabled".into());
    }
    println!("New World benchmark {value}");
    Ok(Value::Null)
}
