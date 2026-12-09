use crate::{error, language::Languages, shell};
use block2::{DynBlock, RcBlock};
use objc2::{
    define_class, exception, msg_send,
    rc::Retained,
    runtime::{Bool, NSObjectProtocol, ProtocolObject},
    AnyThread, DefinedClass,
};
use objc2_foundation::{NSArray, NSBundle, NSError, NSObject, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent, UNNotification,
    UNNotificationDefaultActionIdentifier, UNNotificationPresentationOptions,
    UNNotificationRequest, UNNotificationResponse, UNNotificationSettings, UNNotificationSound,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use serde_json::{json, Value};
use std::{cell::OnceCell, ptr::NonNull, sync::Mutex};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;

const TASKS: &str = "#/notes/tasks/today";

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = AppHandle]
    struct TaskNotifications;

    unsafe impl NSObjectProtocol for TaskNotifications {}

    unsafe impl UNUserNotificationCenterDelegate for TaskNotifications {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            complete: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            complete.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn activated(
            &self,
            center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            complete: &DynBlock<dyn Fn()>,
        ) {
            let id = response.notification().request().identifier();
            if &*response.actionIdentifier() == unsafe { UNNotificationDefaultActionIdentifier }
                && valid_tag(&id.to_string())
            {
                let app = self.ivars().clone();
                let target = app.clone();
                let _ = app.run_on_main_thread(move || {
                    shell::command(&target, json!({ "type": "open", "hash": TASKS }), true);
                });
                center.removeDeliveredNotificationsWithIdentifiers(&NSArray::from_slice(&[&*id]));
            }
            complete.call(());
        }
    }
);

thread_local! {
    static NOTIFICATIONS: OnceCell<(Retained<UNUserNotificationCenter>, Retained<TaskNotifications>)> =
        const { OnceCell::new() };
}

pub fn setup(app: &AppHandle) {
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return;
    }
    let Ok(center) = exception::catch(UNUserNotificationCenter::currentNotificationCenter) else {
        return;
    };
    let delegate: Retained<TaskNotifications> = unsafe {
        msg_send![
            super(TaskNotifications::alloc().set_ivars(app.clone())),
            init
        ]
    };
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    let _ = NOTIFICATIONS.with(|state| state.set((center, delegate)));
}

fn valid_tag(tag: &str) -> bool {
    tag.strip_prefix("reminder:")
        .and_then(|rest| rest.split_once(':'))
        .is_some_and(|(id, time)| uuid::Uuid::parse_str(id).is_ok() && time.parse::<i64>().is_ok())
}

fn permission(status: UNAuthorizationStatus) -> &'static str {
    match status {
        UNAuthorizationStatus::NotDetermined => "default",
        UNAuthorizationStatus::Denied => "denied",
        UNAuthorizationStatus::Authorized
        | UNAuthorizationStatus::Provisional
        | UNAuthorizationStatus::Ephemeral => "granted",
        _ => "unsupported",
    }
}

type Result = std::result::Result<Value, String>;

fn complete(send: oneshot::Sender<Result>) -> impl Fn(Result) {
    let send = Mutex::new(Some(send));
    move |result| {
        if let Some(send) = send.lock().unwrap().take() {
            let _ = send.send(result);
        }
    }
}

fn respond(problem: *mut NSError, value: Value) -> Result {
    // UserNotifications supplies either a live NSError for this callback or a null pointer.
    match unsafe { problem.as_ref() } {
        Some(problem) => Err(problem.localizedDescription().to_string()),
        None => Ok(value),
    }
}

pub async fn call(window: &WebviewWindow, method: &str, arg: &Value) -> Result {
    let delivery = if method == "showTaskReminder" {
        let body = arg["body"]
            .as_str()
            .filter(|body| !body.trim().is_empty() && body.chars().count() <= 512)
            .ok_or("Invalid task reminder text")?;
        let tag = arg["tag"]
            .as_str()
            .filter(|tag| tag.len() <= 80 && valid_tag(tag))
            .ok_or("Invalid task reminder tag")?;
        let title = window.state::<Languages>().message("tasks.reminderTitle");
        Some((title, body.to_owned(), tag.to_owned()))
    } else {
        None
    };
    let request = method == "requestTaskReminderPermission";
    let (send, receive) = oneshot::channel();
    window
        .run_on_main_thread(move || {
            let finish = complete(send);
            NOTIFICATIONS.with(|state| {
                let Some((center, _delegate)) = state.get() else {
                    finish(if delivery.is_some() {
                        Err("System notifications are unavailable".into())
                    } else {
                        Ok(json!("unsupported"))
                    });
                    return;
                };
                if let Some((title, body, tag)) = delivery {
                    let content = UNMutableNotificationContent::new();
                    content.setTitle(&NSString::from_str(&title));
                    content.setBody(&NSString::from_str(&body));
                    content.setSound(Some(&UNNotificationSound::defaultSound()));
                    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
                        &NSString::from_str(&tag),
                        &content,
                        None,
                    );
                    let callback =
                        RcBlock::new(move |problem| finish(respond(problem, Value::Null)));
                    center.addNotificationRequest_withCompletionHandler(&request, Some(&callback));
                } else if request {
                    let callback = RcBlock::new(move |granted: Bool, problem| {
                        finish(respond(
                            problem,
                            json!(if granted.as_bool() {
                                "granted"
                            } else {
                                "denied"
                            }),
                        ));
                    });
                    center.requestAuthorizationWithOptions_completionHandler(
                        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
                        &callback,
                    );
                } else {
                    let callback =
                        RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
                            // The framework keeps the settings alive through this read.
                            finish(Ok(json!(permission(
                                unsafe { settings.as_ref() }.authorizationStatus()
                            ))));
                        });
                    center.getNotificationSettingsWithCompletionHandler(&callback);
                }
            });
        })
        .map_err(error)?;
    receive.await.map_err(error)?
}
