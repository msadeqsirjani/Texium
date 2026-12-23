//! Tracked insertions and deletions, stored beside review comments.
//! Live updates map these offsets on the server; the legacy API still reads
//! older stored changes for files without a live document.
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

pub(super) fn validate(data: &[u8]) -> Result<(), Failure> {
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

pub(super) fn read(root: &Path) -> Result<String, Failure> {
    match read_source(root.join(FILE)) {
        Ok(body) => {
            validate(body.as_bytes())?;
            Ok(body)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("[]".into()),
        Err(e) => Err(error(e)),
    }
}

pub(super) fn for_file(root: &Path, path: &str) -> Result<Vec<Value>, Failure> {
    let body = read(root)?;
    let list: Vec<Value> = serde_json::from_str(&body).map_err(|_| invalid())?;
    Ok(list
        .into_iter()
        .filter(|item| item["path"] == path)
        .collect())
}

/// Prepare both the old and new data so the caller can publish the review
/// metadata together with the accepted text update.
pub(super) fn remap(
    root: &Path,
    path: &str,
    map: impl FnOnce(Vec<Value>) -> Result<Vec<Value>, Failure>,
) -> Result<Option<(String, String)>, Failure> {
    let body = read(root)?;
    let list: Vec<Value> = serde_json::from_str(&body).map_err(|_| invalid())?;
    let (here, mut other): (Vec<_>, Vec<_>) =
        list.iter().cloned().partition(|item| item["path"] == path);
    let next = map(here.clone())?;
    if next == here {
        return Ok(None);
    }
    other.extend(next);
    let next = serde_json::to_string(&other).map_err(error)?;
    if next.len() > LIMIT {
        return Err(invalid());
    }
    validate(next.as_bytes())?;
    Ok(Some((body, next)))
}

pub(super) fn write(root: &Path, body: &str) -> Result<(), Failure> {
    let dir = root.join(".texium");
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        fs::create_dir(&dir).map_err(error)?;
    }
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(error)?;
    file.write_all(body.as_bytes()).map_err(error)?;
    file.persist(root.join(FILE)).map_err(error)?;
    Ok(())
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
    // Active live documents version their suggestions with the text. A whole
    // list from an older client cannot overwrite that state.
    let live = session.live.lock().map_err(error)?;
    if !live.is_empty() {
        return Err((
            StatusCode::CONFLICT,
            "Use live review updates for open files.".into(),
        ));
    }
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
    write(&session.root, &body)?;
    session
        .events
        .emit(serde_json::json!({"type": "comments"}), Some(&headers));
    Ok([(header::ETAG, revision(&body))])
}
