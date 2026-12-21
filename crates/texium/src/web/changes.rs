//! Tracked insertions and deletions, stored beside review comments.
//! Offsets refer to the saved source, so the editor writes them after each save.
use super::{error, read_source, revision, Author, Failure, Session, Signed, LIMIT};
use axum::{
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Extension,
};
use serde_json::Value;
use std::{fs, io::Write, path::Path, sync::Arc};

const FILE: &str = ".texium/changes.json";

fn invalid() -> Failure {
    (StatusCode::BAD_REQUEST, "Invalid tracked changes.".into())
}

fn validate(data: &[u8]) -> Result<(), Failure> {
    let changes: serde_json::Value = serde_json::from_slice(data).map_err(|_| invalid())?;
    let text = |value: &serde_json::Value, max: usize| {
        value
            .as_str()
            .is_some_and(|s| !s.is_empty() && s.len() <= max)
    };
    for change in changes.as_array().ok_or_else(invalid)? {
        if !text(&change["id"], 64)
            || !text(&change["path"], 4096)
            || !matches!(change["kind"].as_str(), Some("insert" | "delete"))
            || !change["at"].as_u64().is_some_and(|n| n <= LIMIT as u64)
            || !text(&change["text"], LIMIT)
            || !text(&change["author"], 512)
            || !change["time"]
                .as_u64()
                .is_some_and(|t| t < 8640000000000000)
            || change.get("authorId").is_some_and(|id| !id.is_i64())
            || change
                .get("context")
                .is_some_and(|c| c.as_str().is_none_or(|s| s.len() > 1024))
        {
            return Err(invalid());
        }
    }
    Ok(())
}

fn read(root: &Path) -> Result<String, Failure> {
    match read_source(root.join(FILE)) {
        Ok(body) => {
            validate(body.as_bytes())?;
            Ok(body)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("[]".into()),
        Err(e) => Err(error(e)),
    }
}

pub(super) async fn list(
    Extension(session): Extension<Arc<Session>>,
) -> Result<impl IntoResponse, Failure> {
    let body = read(&session.root)?;
    Ok(([(header::ETAG, revision(&body))], body))
}

/// On a server, new suggestions carry the signed-in person and old ones keep theirs.
fn stamp(old: &str, new: &str, author: &Author) -> Result<String, Failure> {
    let old: Value = serde_json::from_str(old).map_err(|_| invalid())?;
    let mut new: Value = serde_json::from_str(new).map_err(|_| invalid())?;
    let find = |id: &Value| {
        old.as_array()
            .into_iter()
            .flatten()
            .find(|change| change["id"] == *id)
    };
    for change in new.as_array_mut().ok_or_else(invalid)? {
        let previous = find(&change["id"]).cloned();
        let change = change.as_object_mut().ok_or_else(invalid)?;
        match previous {
            Some(previous) => {
                for field in ["author", "authorId"] {
                    match previous.get(field) {
                        Some(value) => change.insert(field.into(), value.clone()),
                        None => change.remove(field),
                    };
                }
            }
            None => {
                change.insert("author".into(), author.name.clone().into());
                change.insert("authorId".into(), author.id.into());
            }
        }
    }
    Ok(new.to_string())
}

pub(super) async fn save(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    headers: HeaderMap,
    body: String,
) -> Result<impl IntoResponse, Failure> {
    validate(body.as_bytes())?;
    let _lock = session
        .comment_writer
        .try_lock()
        .map_err(|_| (StatusCode::CONFLICT, "Project busy. Try again.".into()))?;
    let current = read(&session.root)?;
    if headers.get(header::IF_MATCH).and_then(|v| v.to_str().ok()) != Some(&revision(&current)) {
        return Err((
            StatusCode::PRECONDITION_FAILED,
            "Tracked changes changed elsewhere. Reload before saving.".into(),
        ));
    }
    let body = match signed {
        Some(Extension(author)) => stamp(&current, &body, &author)?,
        None => body,
    };
    let dir = session.root.join(".texium");
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        fs::create_dir(&dir).map_err(error)?;
    }
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(error)?;
    file.write_all(body.as_bytes()).map_err(error)?;
    file.persist(session.root.join(FILE)).map_err(error)?;
    session
        .events
        .emit(serde_json::json!({"type": "comments"}), Some(&headers));
    Ok([(header::ETAG, revision(&body))])
}
