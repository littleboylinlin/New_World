use super::{
    dispatch_error, failure, store::now, AuditEntry, Client, LocalApi, Operation, Permission, Reply,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::Emitter;
use tokio::sync::oneshot;
use uuid::Uuid;

const MAX_PENDING: usize = 20;
const FINISHED_RETENTION: Duration = Duration::from_secs(5 * 60);

struct Pending {
    operation: Option<Operation>,
    client: Client,
    action: String,
    fingerprint: String,
    impact: Value,
    summary: String,
    expires_at: u64,
    deadline: Instant,
    waiter: Option<oneshot::Sender<Reply>>,
}

impl Pending {
    fn status(&self, id: &str, status: &str, result: Value, error: Value) -> Value {
        json!({
            "confirmationId": id, "action": self.action, "status": status, "expiresAt": self.expires_at,
            "impact": self.impact, "result": result, "error": error,
        })
    }
}

struct Finished {
    client_id: String,
    data: Value,
    settled: Instant,
}

#[derive(Default)]
pub struct Confirmations {
    pending: HashMap<String, Pending>,
    finished: HashMap<String, Finished>,
}

impl Confirmations {
    pub fn len(&self) -> usize {
        self.pending.len()
    }

    fn prune(&mut self) {
        self.finished
            .retain(|_, entry| entry.settled.elapsed() < FINISHED_RETENTION);
    }

    pub fn status(&mut self, id: &str, client: &str) -> Option<Value> {
        self.prune();
        if let Some(entry) = self
            .pending
            .get(id)
            .filter(|entry| entry.client.id == client)
        {
            let state = if entry.operation.is_some() {
                "pending"
            } else {
                "executing"
            };
            return Some(entry.status(id, state, Value::Null, Value::Null));
        }
        self.finished
            .get(id)
            .filter(|entry| entry.client_id == client)
            .map(|entry| entry.data.clone())
    }

    fn finish(&mut self, id: &str, status: &str, result: Value, error: Value, reply: Reply) {
        if let Some(entry) = self.pending.remove(id) {
            self.prune();
            self.finished.insert(
                id.into(),
                Finished {
                    data: entry.status(id, status, result, error),
                    client_id: entry.client.id,
                    settled: Instant::now(),
                },
            );
            if let Some(waiter) = entry.waiter {
                let _ = waiter.send(reply);
            }
        }
    }
}

fn confirmation_error(status: u16, code: &str, message: &str, id: &str) -> Reply {
    let (status, mut payload) = failure(status, code, message);
    payload["error"]["confirmationId"] = json!(id);
    (status, payload)
}

impl LocalApi {
    pub(super) async fn prompt(
        self: &Arc<Self>,
        client: Client,
        operation: Operation,
        result: Value,
    ) -> Reply {
        let id = Uuid::new_v4().to_string();
        let expires_at = now() + self.confirm_timeout.as_millis() as u64;
        let deadline = Instant::now() + self.confirm_timeout;
        let impact = result["impact"].clone();
        let summary = result["targetSummary"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        let Some(fingerprint) = result["fingerprint"]
            .as_str()
            .filter(|value| !value.is_empty())
        else {
            return failure(
                503,
                "confirmation_ui_unavailable",
                "Unable to prepare confirmation.",
            );
        };
        let action = result["confirmedAction"]
            .as_str()
            .unwrap_or(operation.route.action)
            .to_owned();
        let waiting = matches!(operation.query["wait"].as_str(), Some("true" | "1"));
        let (waiter, response) = oneshot::channel();
        let method = operation.method.clone();
        let path = operation.path.clone();
        let request = json!({
            "confirmationId": id, "clientId": client.id, "clientName": client.name,
            "action": action, "impact": impact, "expiresAt": expires_at,
        });
        let denial = {
            let store = crate::lock(&self.store);
            let mut state = crate::lock(&self.confirmations);
            if state.len() == MAX_PENDING {
                Some((
                    429,
                    "too_many_pending_confirmations",
                    "Too many pending confirmations awaiting user decision.",
                ))
            } else if !store.enabled()
                || !store.client(&client.id).is_some_and(|latest| {
                    latest.enabled
                        && latest.same_token(&client)
                        && latest.permits(Permission::Delete)
                })
            {
                Some((
                    403,
                    "forbidden_delete_permission",
                    "Delete permission or AI access was revoked.",
                ))
            } else {
                state.pending.insert(
                    id.clone(),
                    Pending {
                        operation: Some(operation),
                        client: client.clone(),
                        action: action.clone(),
                        fingerprint: fingerprint.into(),
                        summary: summary.clone(),
                        impact: impact.clone(),
                        expires_at,
                        deadline,
                        waiter: waiting.then_some(waiter),
                    },
                );
                None
            }
        };
        if let Some((status, code, message)) = denial {
            self.audit(AuditEntry {
                client: Some(&client),
                method: &method,
                path: &path,
                action: &action,
                outcome: "denied",
                status,
                summary: &summary,
                reason: code,
                confirm_id: None,
            });
            return failure(status, code, message);
        }
        self.audit(AuditEntry {
            client: Some(&client),
            method: &method,
            path: &path,
            action: &action,
            outcome: "pending_confirmation",
            status: 202,
            summary: &summary,
            reason: "",
            confirm_id: Some(&id),
        });
        super::shell::show(&self.app);
        if self
            .app
            .emit_to("main", "new-world:ai-confirm-open", request)
            .is_err()
        {
            let (status, reply) = failure(
                503,
                "confirmation_ui_unavailable",
                "Unable to open confirmation dialog in New_World UI.",
            );
            crate::lock(&self.confirmations).finish(
                &id,
                "failed",
                Value::Null,
                reply["error"].clone(),
                (status, reply.clone()),
            );
            return (status, reply);
        }
        let api = self.clone();
        let timer_id = id.clone();
        tokio::spawn(async move {
            tokio::time::sleep_until(deadline.into()).await;
            api.expire(&timer_id);
        });
        if waiting {
            return response.await.unwrap_or_else(|_| {
                failure(
                    503,
                    "renderer_unavailable",
                    "New_World window is not ready.",
                )
            });
        }
        (
            202,
            json!({
                "ok": false, "status": "pending_confirmation", "confirmationId": id, "expiresAt": expires_at,
                "impact": impact, "pollUrl": format!("/v1/confirmations/{id}"),
                "message": "Human confirmation required in the New_World window before this operation can execute.",
            }),
        )
    }

    fn close_prompt(&self, id: &str, reason: &str) {
        let _ = self.app.emit_to(
            "main",
            "new-world:ai-confirm-close",
            json!({ "confirmationId": id, "reason": reason }),
        );
    }

    pub(super) fn cancel_confirmations(&self, client: Option<&str>, reason: &str) {
        let mut state = crate::lock(&self.confirmations);
        let ids: Vec<_> = state
            .pending
            .iter()
            .filter(|(_, entry)| {
                entry.operation.is_some() && client.is_none_or(|id| entry.client.id == id)
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in &ids {
            let reply = failure(403, reason, "Confirmation cancelled.");
            state.finish(id, "rejected", Value::Null, reply.1["error"].clone(), reply);
        }
        drop(state);
        for id in ids {
            self.close_prompt(&id, reason);
        }
    }

    fn expire(&self, id: &str) {
        let mut state = crate::lock(&self.confirmations);
        let Some(entry) = state.pending.get(id) else {
            return;
        };
        let Some(operation) = &entry.operation else {
            return;
        };
        let client = entry.client.clone();
        let (method, path) = (operation.method.clone(), operation.path.clone());
        let (action, summary) = (entry.action.clone(), entry.summary.clone());
        let reply = confirmation_error(
            408,
            "confirmation_timed_out",
            "Delete or destructive update confirmation timed out; nothing was changed.",
            id,
        );
        state.finish(
            id,
            "timed_out",
            Value::Null,
            reply.1["error"].clone(),
            reply,
        );
        drop(state);
        self.close_prompt(id, "timed_out");
        self.audit(AuditEntry {
            client: Some(&client),
            method: &method,
            path: &path,
            action: &action,
            outcome: "timed_out",
            status: 408,
            summary: &summary,
            reason: "timed_out",
            confirm_id: Some(id),
        });
    }

    fn authorize_confirmation(
        &self,
        client: &Client,
        work: Option<&str>,
        requested: Option<Permission>,
    ) -> Result<Client, &'static str> {
        let store = crate::lock(&self.store);
        let latest = store.client(&client.id).filter(|latest| {
            latest.enabled
                && latest.same_token(client)
                && latest.permits(Permission::Delete)
                && requested.is_none_or(|permission| latest.permits(permission))
        });
        if let Some(latest) = latest.filter(|_| store.enabled()) {
            return if latest.allows_work(work) {
                Ok(latest)
            } else {
                Err("scope_revoked")
            };
        }
        Err("permission_revoked")
    }

    pub(super) async fn confirm(&self, id: &str, approved: bool) -> Value {
        let (operation, client, action, fingerprint, impact, summary) = {
            let mut state = crate::lock(&self.confirmations);
            state.prune();
            let Some(entry) = state.pending.get_mut(id) else {
                let status = state
                    .finished
                    .get(id)
                    .and_then(|entry| entry.data["status"].as_str())
                    .unwrap_or("not_found");
                return json!({ "ok": false, "status": status });
            };
            if entry.operation.is_none() {
                return json!({ "ok": false, "status": "executing" });
            }
            if Instant::now() >= entry.deadline {
                drop(state);
                self.expire(id);
                return json!({ "ok": false, "status": "timed_out" });
            }
            let Some(operation) = entry.operation.take() else {
                return json!({ "ok": false, "status": "executing" });
            };
            (
                operation,
                entry.client.clone(),
                entry.action.clone(),
                entry.fingerprint.clone(),
                entry.impact.clone(),
                entry.summary.clone(),
            )
        };
        if !approved {
            let reply = confirmation_error(
                403,
                "confirmation_rejected",
                "User rejected the operation.",
                id,
            );
            crate::lock(&self.confirmations).finish(
                id,
                "rejected",
                Value::Null,
                reply.1["error"].clone(),
                reply,
            );
            self.audit(AuditEntry {
                client: Some(&client),
                method: "UI",
                path: "confirm-dialog",
                action: &action,
                outcome: "rejected",
                status: 403,
                summary: &summary,
                reason: "user_rejected",
                confirm_id: Some(id),
            });
            return json!({ "ok": true, "status": "rejected" });
        }
        let work = operation.route.params["bookId"]
            .as_str()
            .or_else(|| impact["bookId"].as_str());
        if let Err(code) = self.authorize_confirmation(&client, work, operation.route.permission) {
            let reply = confirmation_error(
                403,
                code,
                "Permission or scope was revoked before execution.",
                id,
            );
            crate::lock(&self.confirmations).finish(
                id,
                "rejected",
                Value::Null,
                reply.1["error"].clone(),
                reply,
            );
            self.audit(AuditEntry {
                client: Some(&client),
                method: "UI",
                path: "confirm-dialog",
                action: &action,
                outcome: "denied",
                status: 403,
                summary: &summary,
                reason: code,
                confirm_id: Some(id),
            });
            return json!({ "ok": false, "status": "rejected", "code": code });
        }
        let result = {
            let _guard = self.operations.lock().await;
            match self.authorize_confirmation(&client, work, operation.route.permission) {
                Ok(latest) => self.execute(json!({
                    "phase": "execute-confirmed", "confirmationId": id, "approvalGrant": Uuid::new_v4(),
                    "expectedFingerprint": fingerprint, "client": latest.public(), "action": action,
                    "params": operation.route.params, "query": operation.query, "body": operation.body,
                })).await,
                Err(code) => dispatch_error(403, code, "AI access, permission, or work scope was revoked before execution."),
            }
        };
        let summary = result["targetSummary"].as_str().unwrap_or(&summary);
        if result["ok"] != true {
            let status = result["statusCode"]
                .as_u64()
                .filter(|code| (400..=599).contains(code))
                .unwrap_or(409) as u16;
            let code = result["code"].as_str().unwrap_or("execution_failed");
            let message = result["message"]
                .as_str()
                .unwrap_or("Confirmed operation failed during execution.");
            let reply = confirmation_error(status, code, message, id);
            crate::lock(&self.confirmations).finish(
                id,
                "failed",
                Value::Null,
                reply.1["error"].clone(),
                reply,
            );
            self.audit(AuditEntry {
                client: Some(&client),
                method: "UI",
                path: "confirm-dialog",
                action: &action,
                outcome: "error",
                status,
                summary,
                reason: result["auditReason"].as_str().unwrap_or(code),
                confirm_id: Some(id),
            });
            return json!({ "ok": false, "status": "failed", "code": code, "message": message });
        }
        let data = result["data"].clone();
        let reply = (
            200,
            json!({ "ok": true, "status": "completed", "confirmationId": id, "data": data }),
        );
        crate::lock(&self.confirmations).finish(id, "completed", data.clone(), Value::Null, reply);
        self.audit(AuditEntry {
            client: Some(&client),
            method: "UI",
            path: "confirm-dialog",
            action: &action,
            outcome: "confirmed",
            status: 200,
            summary,
            reason: result["auditReason"].as_str().unwrap_or(""),
            confirm_id: Some(id),
        });
        json!({ "ok": true, "status": "completed", "data": data })
    }
}
