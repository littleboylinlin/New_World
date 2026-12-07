fn main() {
    for file in [
        "manifest.json",
        "New-World-lang-en.json",
        "New-World-lang-zh-CN.json",
    ] {
        println!("cargo:rerun-if-changed=../public/locales/{file}");
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "desktop_call",
            "provider_connect",
            "provider_result",
        ]),
    ))
    .expect("could not configure the desktop application");
}
