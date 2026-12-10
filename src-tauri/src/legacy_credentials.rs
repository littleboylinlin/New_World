use crate::{backup, load_json, provider, write_json, Paths};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::recover;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
#[derive(Default)]
pub struct Recovery(tokio::sync::OnceCell<()>);

#[cfg(target_os = "macos")]
pub async fn recover(app: &AppHandle) -> Result<(), String> {
    let recovery = app.state::<Recovery>();
    recovery
        .0
        .get_or_try_init(|| async {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || macos::recover(&app))
                .await
                .map_err(crate::error)
        })
        .await?;
    Ok(())
}

#[cfg(any(windows, target_os = "macos"))]
mod transfer {
    use crate::{backup, provider};
    use serde::Deserialize;
    use sha2::{Digest, Sha256};
    use tauri::AppHandle;
    use zeroize::Zeroize;

    pub(super) const MAX_ENVELOPE: u64 = 1024 * 1024;

    #[derive(Deserialize)]
    pub(super) struct Credentials {
        models: Vec<Credential>,
        backup: Option<Credential>,
    }

    #[derive(Deserialize)]
    struct Credential {
        fingerprint: String,
        secret: String,
    }

    impl Credential {
        fn for_reference(&self, reference: &str) -> Option<&str> {
            let digest = format!("{:x}", Sha256::digest(reference.as_bytes()));
            (self.fingerprint == digest && !self.secret.is_empty()).then_some(self.secret.as_str())
        }
    }

    impl Drop for Credential {
        fn drop(&mut self) {
            self.secret.zeroize();
        }
    }

    impl Credentials {
        pub(super) fn restore(&self, app: &AppHandle) -> Result<(), String> {
            let backup = self.backup.as_ref().map(|password| {
                backup::recover_credentials(app, |reference| password.for_reference(reference))
            });
            let models = provider::recover_credentials(app, |reference| {
                self.models
                    .iter()
                    .find_map(|model| model.for_reference(reference))
            });
            models.and(backup.transpose().map(|_| ()))
        }
    }
}

pub fn notice(app: &AppHandle) -> Value {
    let paths = app.state::<Paths>();
    let seen = load_json(&paths.app_data.join("NewWorld-tauri-credential-notice.json"));
    json!({
        "model": seen["model"] != true && provider::has_legacy_credentials(&paths),
        "backup": seen["backup"] != true && backup::has_legacy_password(app),
    })
}

pub fn acknowledge(app: &AppHandle) -> Result<Value, String> {
    let paths = app.state::<Paths>();
    let file = paths.app_data.join("NewWorld-tauri-credential-notice.json");
    let seen = load_json(&file);
    let current = notice(app);
    write_json(
        &file,
        &json!({
            "model": seen["model"] == true || current["model"] == true,
            "backup": seen["backup"] == true || current["backup"] == true,
        }),
    )?;
    Ok(Value::Null)
}
