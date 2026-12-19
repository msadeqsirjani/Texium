//! Project review threads are independent of TeX sources and normal ZIP exports.
use super::revision;
use super::{error, read_source, Failure, Session, LIMIT};
use axum::{
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Extension,
};
use std::{fs, io::Write, path::Path, sync::Arc};

pub(super) const ENTRY: &str = "texium-comments.json";

fn invalid() -> Failure {
    (StatusCode::BAD_REQUEST, "Invalid project comments.".into())
}

pub(super) fn validate(data: &[u8]) -> Result<(), Failure> {
    let threads: serde_json::Value = serde_json::from_slice(data).map_err(|_| invalid())?;
    let text = |value: &serde_json::Value, max: usize| {
        value
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.len() <= max)
    };
    for thread in threads.as_array().ok_or_else(invalid)? {
        let messages = thread["messages"].as_array().ok_or_else(invalid)?;
        if !text(&thread["path"], 4096)
            || !thread["line"]
                .as_u64()
                .is_some_and(|n| n > 0 && n <= LIMIT as u64 + 1)
            || thread
                .get("column")
                .is_some_and(|n| n.as_u64().is_none_or(|v| v > LIMIT as u64))
            || !thread["quote"].as_str().is_some_and(|s| s.len() <= 4096)
            || !thread["resolved"].is_boolean()
            || messages.is_empty()
            || messages.iter().any(|m| {
                !text(&m["author"], 512)
                    || !text(&m["text"], 16000)
                    || !m["time"].as_u64().is_some_and(|t| t < 8640000000000000)
            })
        {
            return Err(invalid());
        }
    }
    Ok(())
}

pub(super) fn read(root: &Path) -> Result<String, Failure> {
    match read_source(root.join(".texium/comments.json")) {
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
pub(super) async fn save(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
    body: String,
) -> Result<impl IntoResponse, Failure> {
    validate(body.as_bytes())?;
    let _lock = session
        .comment_writer
        .try_lock()
        .map_err(|_| (StatusCode::CONFLICT, "Project busy. Try again.".into()))?;
    if headers.get(header::IF_MATCH).and_then(|v| v.to_str().ok())
        != Some(&revision(&read(&session.root)?))
    {
        return Err((
            StatusCode::PRECONDITION_FAILED,
            "Comments changed. Reopen Comments before saving.".into(),
        ));
    }
    let dir = session.root.join(".texium");
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        fs::create_dir(&dir).map_err(error)?;
    }
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(error)?;
    file.write_all(body.as_bytes()).map_err(error)?;
    file.persist(dir.join("comments.json")).map_err(error)?;
    Ok([(header::ETAG, revision(&body))])
}
