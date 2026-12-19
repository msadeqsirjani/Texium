//! Tracked insertions and deletions, stored beside review comments.
//! Offsets refer to the saved source, so the editor writes them after each save.
use super::{error, read_source, revision, Failure, Session, LIMIT};
use axum::{
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Extension,
};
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
            "Tracked changes changed elsewhere. Reload before saving.".into(),
        ));
    }
    let dir = session.root.join(".texium");
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        fs::create_dir(&dir).map_err(error)?;
    }
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(error)?;
    file.write_all(body.as_bytes()).map_err(error)?;
    file.persist(session.root.join(FILE)).map_err(error)?;
    Ok([(header::ETAG, revision(&body))])
}
