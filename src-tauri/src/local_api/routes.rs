use super::store::Permission::{self, Create, Delete, Read, Update};
use percent_encoding::percent_decode_str;
use serde_json::{Map, Value};

const ROUTES: &[(&str, &str, &str, Option<Permission>)] = &[
    ("GET", "/v1/health", "health", None),
    ("GET", "/v1/capabilities", "capabilities", None),
    ("GET", "/v1/confirmations/:id", "confirmation.get", None),
    ("GET", "/v1/libraries", "libraries.list", Some(Read)),
    ("GET", "/v1/groups", "libraries.list", Some(Read)),
    ("GET", "/v1/works", "works.list", Some(Read)),
    ("POST", "/v1/works", "works.create", Some(Create)),
    ("GET", "/v1/works/:library/:bookId", "works.get", Some(Read)),
    (
        "PATCH",
        "/v1/works/:library/:bookId",
        "works.update",
        Some(Update),
    ),
    (
        "DELETE",
        "/v1/works/:library/:bookId",
        "works.delete",
        Some(Delete),
    ),
    (
        "GET",
        "/v1/works/:library/:bookId/editions",
        "editions.list",
        Some(Read),
    ),
    (
        "POST",
        "/v1/works/:library/:bookId/editions",
        "editions.create",
        Some(Create),
    ),
    (
        "GET",
        "/v1/works/:library/:bookId/editions/:editionId",
        "editions.get",
        Some(Read),
    ),
    (
        "DELETE",
        "/v1/works/:library/:bookId/editions/:editionId",
        "editions.delete",
        Some(Delete),
    ),
    (
        "GET",
        "/v1/works/:library/:bookId/editions/:editionId/chapters",
        "chapters.list",
        Some(Read),
    ),
    (
        "POST",
        "/v1/works/:library/:bookId/editions/:editionId/chapters",
        "chapters.create",
        Some(Create),
    ),
    (
        "PUT",
        "/v1/works/:library/:bookId/editions/:editionId/chapters",
        "chapters.replaceBatch",
        Some(Update),
    ),
    (
        "PATCH",
        "/v1/works/:library/:bookId/editions/:editionId/chapters/reorder",
        "chapters.reorder",
        Some(Update),
    ),
    (
        "GET",
        "/v1/works/:library/:bookId/editions/:editionId/chapters/:chapterId",
        "chapters.get",
        Some(Read),
    ),
    (
        "PUT",
        "/v1/works/:library/:bookId/editions/:editionId/chapters/:chapterId",
        "chapters.update",
        Some(Update),
    ),
    (
        "PATCH",
        "/v1/works/:library/:bookId/editions/:editionId/chapters/:chapterId",
        "chapters.update",
        Some(Update),
    ),
    (
        "DELETE",
        "/v1/works/:library/:bookId/editions/:editionId/chapters/:chapterId",
        "chapters.delete",
        Some(Delete),
    ),
    (
        "POST",
        "/v1/works/reference/:bookId/sources",
        "sources.create",
        Some(Create),
    ),
    (
        "GET",
        "/v1/works/reference/:bookId/sources/:sourceId",
        "sources.get",
        Some(Read),
    ),
    (
        "DELETE",
        "/v1/works/reference/:bookId/sources/:sourceId",
        "sources.delete",
        Some(Delete),
    ),
    ("GET", "/v1/search", "search", Some(Read)),
    ("GET", "/v1/stats", "stats.get", Some(Read)),
    ("GET", "/v1/ideas", "ideas.list", Some(Read)),
    ("POST", "/v1/ideas", "ideas.create", Some(Create)),
    ("PATCH", "/v1/ideas/:ideaId", "ideas.update", Some(Update)),
    ("DELETE", "/v1/ideas/:ideaId", "ideas.delete", Some(Delete)),
];

pub struct Route {
    pub action: &'static str,
    pub permission: Option<Permission>,
    pub params: Value,
}

pub fn catalog() -> Vec<String> {
    ROUTES
        .iter()
        .map(|(method, path, _, _)| format!("{method} {path}"))
        .collect()
}

pub fn find(method: &str, path: &str) -> Result<Option<Route>, ()> {
    let parts: Vec<_> = path
        .split('/')
        .filter(|part| !part.is_empty())
        .map(|part| {
            for (index, byte) in part.bytes().enumerate() {
                if byte == b'%'
                    && !part
                        .as_bytes()
                        .get(index + 1..index + 3)
                        .is_some_and(|hex| hex.iter().all(u8::is_ascii_hexdigit))
                {
                    return Err(());
                }
            }
            percent_decode_str(part).decode_utf8().map_err(|_| ())
        })
        .collect::<Result<_, _>>()?;
    let at = |index: usize| parts.get(index).map(|part| part.as_ref()).unwrap_or("");
    if at(0) != "v1" {
        return Ok(None);
    }
    let forbidden = match at(1) {
        "confirm" => Some("self_confirm_attempt"),
        "confirmations"
            if (parts.len() >= 3 && method != "GET")
                || (parts.len() == 4 && matches!(at(3), "confirm" | "approve" | "accept")) =>
        {
            Some("self_confirm_attempt")
        }
        "trash" | "revisions" | "revision-blobs" | "idea-revisions" | "history" | "backups" => {
            Some("recovery_access_forbidden")
        }
        "ideas" if matches!(at(3), "revisions" | "history") => Some("recovery_access_forbidden"),
        "works"
            if matches!(at(4), "trash" | "revisions" | "history")
                || [6, 8]
                    .into_iter()
                    .any(|index| matches!(at(index), "revisions" | "history")) =>
        {
            Some("recovery_access_forbidden")
        }
        _ => None,
    };
    if let Some(action) = forbidden {
        return Ok(Some(Route {
            action,
            permission: None,
            params: Value::Null,
        }));
    }
    for &(verb, pattern, action, permission) in ROUTES {
        if method != verb {
            continue;
        }
        let segments = pattern[1..].split('/');
        if segments.clone().count() != parts.len() {
            continue;
        }
        let mut params = Map::new();
        let matched = segments
            .zip(parts.iter())
            .enumerate()
            .all(|(index, (segment, part))| {
                let variable = if index == 2 && action.starts_with("sources.") {
                    Some("library")
                } else {
                    segment.strip_prefix(':')
                };
                if let Some(name) = variable {
                    params.insert(
                        if action == "confirmation.get" {
                            "confirmationId"
                        } else {
                            name
                        }
                        .into(),
                        Value::String(part.to_string()),
                    );
                    true
                } else {
                    segment == part.as_ref()
                }
            });
        if matched {
            return Ok(Some(Route {
                action,
                permission,
                params: Value::Object(params),
            }));
        }
    }
    Ok(None)
}
