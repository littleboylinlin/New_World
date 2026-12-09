use crate::{error, load_json, location::MARKER, write_json, Paths};
use objc2_foundation::NSAppleEventManager;
use objc2_service_management::{SMAppService, SMAppServiceStatus};
use serde_json::{json, Value};
use tauri::{Manager, WebviewWindow};

const BUNDLE_ID: &str = "com.littleboylinlin.newworld";

pub fn opened_at_login() -> bool {
    let Some(event) = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent() else {
        return false;
    };
    event.eventID() == u32::from_be_bytes(*b"oapp")
        && event
            .paramDescriptorForKeyword(u32::from_be_bytes(*b"prdt"))
            .is_some_and(|descriptor| descriptor.enumCodeValue() == u32::from_be_bytes(*b"lgit"))
}

fn label(status: SMAppServiceStatus) -> &'static str {
    match status {
        SMAppServiceStatus::Enabled => "on",
        SMAppServiceStatus::RequiresApproval => "approval",
        _ => "off",
    }
}

fn registration_needed(status: SMAppServiceStatus, previous: &Value) -> bool {
    status == SMAppServiceStatus::NotRegistered && previous == "on"
}

fn change(service: &SMAppService, enabled: bool) -> Result<SMAppServiceStatus, String> {
    let before = unsafe { service.status() };
    if (enabled && before == SMAppServiceStatus::Enabled) || (!enabled && label(before) == "off") {
        return Ok(before);
    }
    // A main app can only register or unregister its own installed bundle on macOS 13 and later.
    let result = unsafe {
        if enabled {
            service.registerAndReturnError()
        } else {
            service.unregisterAndReturnError()
        }
    };
    let actual = unsafe { service.status() };
    if (enabled && label(actual) != "off") || (!enabled && label(actual) == "off") {
        return Ok(actual);
    }
    Err(result
        .err()
        .map_or_else(|| "Login item change failed".into(), error))
}

async fn reconcile(window: &WebviewWindow, desired: Option<bool>) -> Result<Value, String> {
    let app = window.app_handle().clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let operation = || -> Result<Value, String> {
                let paths = app.state::<Paths>();
                let receipt = paths.app_data.join("NewWorld-tauri-macos-login.json");
                let previous = load_json(&paths.native.join(MARKER))["macosLoginItem"].take();
                let service = unsafe { SMAppService::mainAppService() };
                let status = unsafe { service.status() };
                let status = if let Some(enabled) = desired {
                    let status = change(&service, enabled)?;
                    write_json(&receipt, &json!({ "handled": true }))?;
                    status
                } else if app.config().identifier == BUNDLE_ID
                    && previous.is_string()
                    && load_json(&receipt)["handled"] != true
                {
                    let status = if registration_needed(status, &previous) {
                        change(&service, true)?
                    } else {
                        status
                    };
                    write_json(&receipt, &json!({ "handled": true }))?;
                    status
                } else {
                    status
                };
                Ok(json!(label(status)))
            };
            let _ = send.send(operation());
        })
        .map_err(error)?;
    receive.await.map_err(error)?
}

pub async fn adopt(window: &WebviewWindow) -> Result<(), String> {
    reconcile(window, None).await.map(|_| ())
}

pub async fn call(window: &WebviewWindow, method: &str, value: &Value) -> Result<Value, String> {
    let desired = if method == "setLoginItem" {
        Some(value.as_bool().ok_or("Invalid login item setting")?)
    } else {
        None
    };
    reconcile(window, desired).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_signed_app_approval_and_only_adopts_an_enabled_electron_item() {
        assert_eq!(label(SMAppServiceStatus::RequiresApproval), "approval");
        assert!(registration_needed(
            SMAppServiceStatus::NotRegistered,
            &json!("on")
        ));
        for state in ["off", "approval"] {
            assert!(!registration_needed(
                SMAppServiceStatus::NotRegistered,
                &json!(state)
            ));
        }
        assert!(!registration_needed(
            SMAppServiceStatus::RequiresApproval,
            &json!("on")
        ));
    }
}
