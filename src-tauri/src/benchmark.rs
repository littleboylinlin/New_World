use serde_json::Value;
use tauri::Webview;

pub fn enabled() -> bool {
    std::env::var_os("NEW_WORLD_MACOS_BENCHMARK").is_some()
        && std::env::var_os("NEW_WORLD_TAURI_TEST_APP_DATA").is_some()
}

pub fn run(webview: &Webview) {
    if enabled() && webview.label() == "main" {
        let probe = include_str!("../../tests/tauri/macos-benchmark-page.js");
        let _ = webview.eval(format!(
            "({probe})(value => window.__TAURI_INTERNALS__.invoke('desktop_call', {{ method: 'benchmarkSample', args: [value] }}))"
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
