mod confirmations;
mod routes;
mod store;

use crate::shell;
use axum::{
    body::{self, Body},
    extract::{Request, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    net::Ipv4Addr,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use store::{Client, Permission, Store};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewWindow};
use tokio::{
    net::TcpListener,
    sync::{oneshot, Mutex as AsyncMutex},
    task::JoinHandle,
    time::timeout,
};
use uuid::Uuid;

const MAX_BODY: usize = 8 * 1024 * 1024;
type Reply = (u16, Value);

struct Server {
    listener: Option<JoinHandle<()>>,
    stop: Option<oneshot::Sender<()>>,
    listening_port: Option<u16>,
    error: Option<String>,
}

struct Dispatch {
    ready: bool,
    receiver: Option<(Uuid, oneshot::Sender<Value>)>,
}

pub struct LocalApi {
    app: AppHandle,
    store: Mutex<Store>,
    server: AsyncMutex<Server>,
    operations: AsyncMutex<()>,
    dispatch: Mutex<Dispatch>,
    confirmations: Mutex<confirmations::Confirmations>,
    confirm_timeout: Duration,
}

struct Operation {
    method: String,
    path: String,
    route: routes::Route,
    query: Value,
    body: Value,
}

struct AuditEntry<'a> {
    client: Option<&'a Client>,
    method: &'a str,
    path: &'a str,
    action: &'a str,
    outcome: &'a str,
    status: u16,
    summary: &'a str,
    reason: &'a str,
    confirm_id: Option<&'a str>,
}

impl LocalApi {
    pub fn new(app: &AppHandle, root: &Path) -> Arc<Self> {
        let confirm_timeout = if cfg!(debug_assertions) {
            std::env::var("NEW_WORLD_AI_TEST_TIMEOUT_MS")
                .ok()
                .and_then(|ms| ms.parse().ok())
                .filter(|ms| (500..=60_000).contains(ms))
                .unwrap_or(60_000)
        } else {
            60_000
        };
        Arc::new(Self {
            app: app.clone(),
            store: Mutex::new(Store::new(root)),
            server: AsyncMutex::new(Server {
                listener: None,
                stop: None,
                listening_port: None,
                error: None,
            }),
            operations: AsyncMutex::new(()),
            dispatch: Mutex::new(Dispatch {
                ready: false,
                receiver: None,
            }),
            confirmations: Mutex::new(confirmations::Confirmations::default()),
            confirm_timeout: Duration::from_millis(confirm_timeout),
        })
    }

    async fn state(&self) -> Value {
        let server = self.server.lock().await;
        let store = crate::lock(&self.store);
        let mut state = store.state();
        state["bridge"] = json!({
            "running": server.listener.as_ref().is_some_and(|listener| !listener.is_finished()),
            "enabled": store.enabled(), "host": "127.0.0.1", "configuredPort": store.port(),
            "port": server.listening_port.unwrap_or(store.port()), "error": server.error,
            "pendingConfirmations": crate::lock(&self.confirmations).len(),
        });
        state
    }

    async fn sync(self: &Arc<Self>) {
        let mut server = self.server.lock().await;
        let (enabled, port) = {
            let store = crate::lock(&self.store);
            (store.enabled(), store.port())
        };
        if enabled
            && server.listening_port == Some(port)
            && server
                .listener
                .as_ref()
                .is_some_and(|listener| !listener.is_finished())
        {
            return;
        }
        self.cancel_confirmations(None, "bridge_stopped");
        if let Some(stop) = server.stop.take() {
            let _ = stop.send(());
        }
        if let Some(mut listener) = server.listener.take() {
            if timeout(Duration::from_secs(2), &mut listener)
                .await
                .is_err()
            {
                listener.abort();
                let _ = listener.await;
            }
        }
        server.listening_port = None;
        if !enabled {
            return;
        }
        match TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
            Ok(listener) => {
                let router = Router::new().fallback(handle).with_state(self.clone());
                let (stop, stopping) = oneshot::channel();
                server.stop = Some(stop);
                server.listening_port = Some(port);
                server.error = None;
                server.listener = Some(tokio::spawn(async move {
                    if let Err(problem) = axum::serve(listener, router)
                        .with_graceful_shutdown(async {
                            let _ = stopping.await;
                        })
                        .await
                    {
                        eprintln!("New World local API: {problem}");
                    }
                }));
            }
            Err(problem) => server.error = Some(problem.to_string()),
        }
    }

    pub fn reset(app: &AppHandle) {
        let api = app.state::<Arc<Self>>();
        let mut dispatch = crate::lock(&api.dispatch);
        dispatch.ready = false;
        dispatch.receiver = None;
        drop(dispatch);
        api.cancel_confirmations(None, "renderer_unavailable");
    }

    pub async fn ready(window: &WebviewWindow) {
        let api = window.state::<Arc<Self>>();
        crate::lock(&api.dispatch).ready = true;
        api.sync().await;
    }

    async fn execute(&self, payload: Value) -> Value {
        let call_id = Uuid::new_v4();
        let (sender, receiver) = oneshot::channel();
        {
            let mut state = crate::lock(&self.dispatch);
            if !state.ready {
                return dispatch_error(
                    503,
                    "renderer_unavailable",
                    "New_World window is not ready.",
                );
            }
            state.receiver = Some((call_id, sender));
        }
        if self
            .app
            .emit_to(
                "main",
                "new-world:ai-dispatch",
                json!({ "callId": call_id, "payload": payload }),
            )
            .is_err()
        {
            crate::lock(&self.dispatch).receiver = None;
            return dispatch_error(
                503,
                "renderer_unavailable",
                "Failed to contact application window.",
            );
        }
        let result = timeout(Duration::from_secs(15), receiver).await;
        crate::lock(&self.dispatch).receiver = None;
        match result {
            Ok(Ok(value)) => value,
            Ok(Err(_)) => dispatch_error(
                503,
                "renderer_unavailable",
                "New_World window is not ready.",
            ),
            Err(_) => dispatch_error(504, "dispatch_timeout", "Renderer operation timed out."),
        }
    }

    fn dispatch_result(&self, id: &Value, value: &Value) {
        let mut state = crate::lock(&self.dispatch);
        let call_id = id.as_str().and_then(|id| Uuid::parse_str(id).ok());
        if state
            .receiver
            .as_ref()
            .is_some_and(|(expected, _)| call_id.as_ref() == Some(expected))
        {
            if let Some((_, sender)) = state.receiver.take() {
                let _ = sender.send(value.clone());
            }
        }
    }

    fn audit(&self, entry: AuditEntry<'_>) {
        let mut record = json!({
            "clientId": entry.client.map(|client| &client.id),
            "clientName": entry.client.map(|client| &client.name),
            "method": entry.method,
            "path": entry.path,
            "action": entry.action,
            "outcome": entry.outcome,
            "statusCode": entry.status,
            "targetSummary": entry.summary.chars().take(240).collect::<String>(),
            "reason": entry.reason.chars().take(240).collect::<String>(),
            "confirmId": entry.confirm_id,
        });
        let _ = crate::lock(&self.store).append_audit(&mut record);
    }

    async fn request(self: &Arc<Self>, request: Request) -> Reply {
        let (parts, body) = request.into_parts();
        if !valid_host(
            parts
                .headers
                .get(header::HOST)
                .and_then(|host| host.to_str().ok()),
        ) {
            return failure(
                403,
                "invalid_host_header",
                "Untrusted Host header rejected.",
            );
        }
        if parts.headers.contains_key(header::ORIGIN)
            || parts.headers.contains_key("sec-fetch-site")
        {
            return failure(
                403,
                "browser_origin_forbidden",
                "Cross-origin or browser-origin requests are not allowed.",
            );
        }
        let method = parts.method.as_str();
        let path = parts.uri.path();
        let route = match routes::find(method, path) {
            Ok(Some(route)) => route,
            Ok(None) => {
                return failure(
                    404,
                    "not_found",
                    &format!("Unknown endpoint: {method} {path}"),
                )
            }
            Err(()) => return failure(400, "invalid_url_encoding", "Malformed URL path encoding."),
        };
        if route.action == "health" {
            return (
                200,
                json!({ "ok": true, "service": "new-world-ai", "apiVersion": "v1", "confirmationRequiredForDelete": true }),
            );
        }
        let (enabled, client) = {
            let store = crate::lock(&self.store);
            (
                store.enabled(),
                bearer(&parts.headers).and_then(|token| store.authenticate(token)),
            )
        };
        if !enabled {
            return failure(
                503,
                "ai_disabled",
                "AI integration is disabled in New_World settings.",
            );
        }
        let mut operation = Operation {
            method: method.into(),
            path: path.into(),
            route,
            query: Value::Object(serde_json::Map::new()),
            body: json!({}),
        };
        let Some(client) = client else {
            let token = bearer(&parts.headers).is_some();
            self.audit(AuditEntry {
                client: None,
                method,
                path,
                action: operation.route.action,
                outcome: "denied",
                status: 401,
                summary: "",
                reason: if token {
                    "invalid_token"
                } else {
                    "missing_bearer_token"
                },
                confirm_id: None,
            });
            return failure(
                401,
                "unauthorized",
                if token {
                    "Invalid AI access token."
                } else {
                    "Valid Bearer token is required."
                },
            );
        };
        if let Some((code, message)) = denied(&operation, &client) {
            self.audit(AuditEntry {
                client: Some(&client),
                method,
                path,
                action: operation.route.action,
                outcome: "denied",
                status: 403,
                summary: "",
                reason: &code,
                confirm_id: None,
            });
            return failure(
                403,
                if code.starts_with("missing_") {
                    "permission_denied"
                } else {
                    &code
                },
                &message,
            );
        }
        if let Err(problem) = crate::lock(&self.store).touch(&client.id) {
            return failure(500, "internal_error", &problem);
        }
        match operation.route.action {
            "capabilities" => {
                self.audit(AuditEntry {
                    client: Some(&client),
                    method,
                    path,
                    action: "capabilities",
                    outcome: "allowed",
                    status: 200,
                    summary: "",
                    reason: "",
                    confirm_id: None,
                });
                return (
                    200,
                    json!({ "ok": true, "apiVersion": "v1", "data": {
                        "apiVersion": "v1", "client": client.capability(),
                        "rules": { "humanConfirmationRequiredForDelete": true, "destructiveUpdateGuardActive": true, "localOnly": true },
                        "endpoints": routes::catalog(),
                    }}),
                );
            }
            "confirmation.get" => {
                let id = operation.route.params["confirmationId"]
                    .as_str()
                    .unwrap_or_default();
                if let Some(value) = crate::lock(&self.confirmations).status(id, &client.id) {
                    return (200, json!({ "ok": true, "data": value }));
                }
                self.audit(AuditEntry {
                    client: Some(&client),
                    method,
                    path,
                    action: "confirmation.get",
                    outcome: "denied",
                    status: 404,
                    summary: "",
                    reason: "confirmation_not_found",
                    confirm_id: Some(id),
                });
                return failure(
                    404,
                    "confirmation_not_found",
                    "Confirmation request not found for this AI client.",
                );
            }
            _ => {}
        }
        if matches!(method, "POST" | "PUT" | "PATCH" | "DELETE") {
            match read_body(&parts.headers, body).await {
                Ok(value) => operation.body = value,
                Err((status, code, message)) => {
                    self.audit(AuditEntry {
                        client: Some(&client),
                        method,
                        path,
                        action: operation.route.action,
                        outcome: "error",
                        status,
                        summary: "",
                        reason: code,
                        confirm_id: None,
                    });
                    return failure(status, code, message);
                }
            }
        }
        if let Some(query) = parts.uri.query() {
            if let Ok(parsed) = Url::parse(&format!("http://127.0.0.1/?{query}")) {
                operation.query = Value::Object(
                    parsed
                        .query_pairs()
                        .map(|(key, value)| (key.into_owned(), json!(value)))
                        .collect(),
                );
            }
        }
        if operation.body["skipHistory"] == true
            || operation.body["preserveHistory"] == false
            || matches!(operation.query["skipHistory"].as_str(), Some("true" | "1"))
            || matches!(
                operation.query["preserveHistory"].as_str(),
                Some("false" | "0")
            )
        {
            let code = "history_protection_non_bypassable";
            self.audit(AuditEntry {
                client: Some(&client),
                method,
                path,
                action: operation.route.action,
                outcome: "denied",
                status: 403,
                summary: "",
                reason: code,
                confirm_id: None,
            });
            return failure(
                403,
                code,
                "Automatic pre-edit revision history protection cannot be skipped or disabled.",
            );
        }
        let result = {
            let _guard = self.operations.lock().await;
            let latest = {
                let store = crate::lock(&self.store);
                store.client(&client.id).filter(|latest| {
                    store.enabled()
                        && latest.enabled
                        && latest.same_token(&client)
                        && operation.route.permission.is_none_or(|p| latest.permits(p))
                })
            };
            let Some(latest) = latest else {
                self.audit(AuditEntry {
                    client: Some(&client),
                    method,
                    path,
                    action: operation.route.action,
                    outcome: "denied",
                    status: 403,
                    summary: "",
                    reason: "permission_revoked",
                    confirm_id: None,
                });
                return failure(
                    403,
                    "permission_revoked",
                    "AI access or permission was revoked before execution.",
                );
            };
            self.execute(json!({
                "phase": if operation.route.permission == Some(Permission::Delete) { "prepare-delete" } else { "execute" },
                "client": latest.public(), "action": operation.route.action, "params": operation.route.params,
                "query": operation.query, "body": operation.body,
            })).await
        };
        if result["requiresConfirmation"] == true {
            return self.prompt(client, operation, result).await;
        }
        let (status, payload) = execution_reply(&result);
        let outcome = match status {
            200..=299 => "allowed",
            401 | 403 => "denied",
            409 => "conflict",
            _ => "error",
        };
        self.audit(AuditEntry {
            client: Some(&client),
            method,
            path,
            action: operation.route.action,
            outcome,
            status,
            summary: result["targetSummary"].as_str().unwrap_or_default(),
            reason: result["auditReason"]
                .as_str()
                .or_else(|| result["code"].as_str())
                .unwrap_or_default(),
            confirm_id: None,
        });
        (status, payload)
    }

    pub async fn call(
        window: &WebviewWindow,
        method: &str,
        args: &[Value],
    ) -> Result<Value, String> {
        let api = window.state::<Arc<Self>>();
        let arg = args.first().unwrap_or(&Value::Null);
        match method {
            "getAiState" => Ok(api.state().await),
            "setAiEnabled" => {
                crate::lock(&api.store).set_enabled(*arg == true)?;
                api.sync().await;
                Ok(api.state().await)
            }
            "setAiPort" => {
                crate::lock(&api.store).set_port(arg)?;
                api.sync().await;
                Ok(api.state().await)
            }
            "createAiClient" => {
                let (client, token) = crate::lock(&api.store).create(arg)?;
                Ok(json!({ "state": api.state().await, "client": client.public(), "token": token }))
            }
            "updateAiClient" => {
                let id = arg.as_str().ok_or("Invalid AI client")?;
                let updated = {
                    let mut store = crate::lock(&api.store);
                    let previous = store.client(id).ok_or("AI client not found.")?;
                    let updated = store.update(id, args.get(1).unwrap_or(&Value::Null))?;
                    if updated.authorization_changed(&previous) {
                        drop(store);
                        api.cancel_confirmations(Some(id), "client_updated");
                    }
                    updated
                };
                Ok(json!({ "state": api.state().await, "client": updated.public() }))
            }
            "rotateAiToken" => {
                let id = arg.as_str().ok_or("Invalid AI client")?;
                let (client, token) = crate::lock(&api.store).rotate(id)?;
                api.cancel_confirmations(Some(id), "client_revoked");
                Ok(json!({ "state": api.state().await, "client": client.public(), "token": token }))
            }
            "deleteAiClient" => {
                let id = arg.as_str().ok_or("Invalid AI client")?;
                crate::lock(&api.store).delete(id)?;
                api.cancel_confirmations(Some(id), "client_deleted");
                Ok(api.state().await)
            }
            "listAiAudit" => Ok(json!(
                crate::lock(&api.store).audit(arg.as_u64().unwrap_or(100).min(500) as usize)
            )),
            "clearAiAudit" => {
                crate::lock(&api.store).clear_audit()?;
                Ok(json!([]))
            }
            "aiDispatchResult" => {
                api.dispatch_result(arg, args.get(1).unwrap_or(&Value::Null));
                Ok(Value::Null)
            }
            "aiConfirmDecision" => Ok(api
                .confirm(
                    arg.as_str().unwrap_or(""),
                    args.get(1).is_some_and(|value| value == true),
                )
                .await),
            _ => Err("Invalid AI API operation".into()),
        }
    }
}

fn valid_host(host: Option<&str>) -> bool {
    let host = host.unwrap_or("").trim().to_ascii_lowercase();
    ["127.0.0.1", "localhost", "[::1]"].iter().any(|allowed| {
        host == *allowed
            || host
                .strip_prefix(allowed)
                .and_then(|rest| rest.strip_prefix(':'))
                .is_some_and(|port| {
                    (1..=5).contains(&port.len()) && port.bytes().all(|byte| byte.is_ascii_digit())
                })
    })
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    let mut entries = headers.get_all(header::AUTHORIZATION).iter();
    let header = entries.next()?.to_str().ok()?;
    let mut words = header.split_ascii_whitespace();
    let kind = words.next()?;
    let token = words.next()?;
    (kind.eq_ignore_ascii_case("bearer") && words.next().is_none() && entries.next().is_none())
        .then_some(token)
}

fn denied(operation: &Operation, client: &Client) -> Option<(String, String)> {
    let (code, message) = match operation.route.action {
        "self_confirm_attempt" => ("api_confirmation_forbidden", "Human confirmation in the New_World native dialog is mandatory; AI cannot approve its own confirmation via API."),
        "recovery_access_forbidden" => ("recovery_data_forbidden", "Trash, revision history, and backup recovery storage are isolated from the AI API and can only be managed in the New_World window."),
        _ if !client.enabled => ("client_disabled", "This AI client configuration is currently disabled."),
        _ => {
            let permission = operation.route.permission.filter(|permission| !client.permits(*permission))?.name();
            return Some((format!("missing_{permission}_permission"), format!("AI client \"{}\" does not have \"{permission}\" permission.", client.name)));
        }
    };
    Some((code.into(), message.into()))
}

async fn read_body(
    headers: &HeaderMap,
    body: Body,
) -> Result<Value, (u16, &'static str, &'static str)> {
    let too_large = (413, "payload_too_large", "Request body too large.");
    if headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<usize>().ok())
        .is_some_and(|size| size > MAX_BODY)
    {
        return Err(too_large);
    }
    let bytes = timeout(Duration::from_secs(20), body::to_bytes(body, MAX_BODY))
        .await
        .map_err(|_| (408, "invalid_body", "Request body timed out."))?
        .map_err(|_| too_large)?;
    if bytes.iter().all(|byte| byte.is_ascii_whitespace()) {
        return Ok(json!({}));
    }
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| (400, "invalid_json", "Malformed JSON body."))?;
    value
        .is_object()
        .then_some(value)
        .ok_or((400, "invalid_json", "JSON object body required."))
}

fn failure(status: u16, code: &str, message: &str) -> Reply {
    (
        status,
        json!({ "ok": false, "error": { "code": code, "message": message } }),
    )
}

fn dispatch_error(status: u16, code: &str, message: &str) -> Value {
    json!({ "ok": false, "statusCode": status, "code": code, "message": message })
}

fn execution_reply(result: &Value) -> Reply {
    let ok = result["ok"] == true;
    let status = result["statusCode"]
        .as_u64()
        .filter(|status| (200..=599).contains(status))
        .unwrap_or(if ok { 200 } else { 400 }) as u16;
    if ok {
        return (status, json!({ "ok": true, "data": result["data"] }));
    }
    let (status, mut reply) = failure(
        status,
        result["code"].as_str().unwrap_or("request_failed"),
        result["message"].as_str().unwrap_or("Operation rejected."),
    );
    if let (Some(details), Some(out)) = (
        result["details"].as_object(),
        reply["error"].as_object_mut(),
    ) {
        out.extend(details.clone());
    }
    (status, reply)
}

async fn handle(State(api): State<Arc<LocalApi>>, request: Request) -> Response {
    // A closed client connection must not release the operation lock while its renderer work is active.
    let (status, body) = tokio::spawn(async move { api.request(request).await })
        .await
        .unwrap_or_else(|_| failure(500, "internal_error", "Operation failed."));
    let mut response = (
        StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        Json(body),
    )
        .into_response();
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response.headers_mut().insert(
        "x-content-type-options",
        header::HeaderValue::from_static("nosniff"),
    );
    response
}
