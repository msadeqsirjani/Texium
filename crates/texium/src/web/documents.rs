//! Project metadata, editor preferences and source reads and saves.
use super::{
    change, compile::compile_settings, error, history, read_source, revision, selected, Failure,
    Session, LIMIT,
};
use axum::{
    extract::RawQuery,
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Extension,
};
use std::fs;
use std::io::Write;
use std::sync::Arc;
use texium_core::Build;

pub(super) async fn project(
    Extension(session): Extension<Arc<Session>>,
) -> Result<String, Failure> {
    let preferences = saved_preferences(&session);
    describe(&session, preferences)
}

pub(super) fn saved_preferences(session: &Session) -> Option<serde_json::Value> {
    let text = read_source(session.root.join(".texium/editor.json")).ok()?;
    serde_json::from_str(&text).ok()
}

/// What the editor needs to know when it opens a project.
pub(super) fn describe(
    session: &Session,
    preferences: Option<serde_json::Value>,
) -> Result<String, Failure> {
    let dir = session.root.canonicalize().map_err(error)?;
    let main = compile_settings(session)?.main;
    let tree = session.tree.lock().map_err(error)?;
    Ok(serde_json::json!({
        "name": session.title().unwrap_or_else(||dir.file_name().unwrap_or_default().to_string_lossy().into_owned()),
        "git": fs::symlink_metadata(session.root.join(".git")).is_ok_and(|m| m.is_dir() || m.is_file()),
        "files": tree.files, "folders":tree.folders,"assets":tree.assets,"generation":tree.generation,
        "version": env!("CARGO_PKG_VERSION"),
        "engine": Build::from_project(&session.root.join(&main), None).ok().map(|job| job.engine().executable()),
        "main": main,
        "runtime": dir.join("Texium.runtime.lock").is_file(),
        "locked": dir.join("Texium.lock").is_file(),
        "preferences": preferences,
    })
    .to_string())
}

pub(super) async fn preferences(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
    body: String,
) -> Result<StatusCode, Failure> {
    check_preferences(&body)?;
    save_preferences(&session, &body)?;
    session
        .events
        .emit(serde_json::json!({"type": "settings"}), Some(&headers));
    Ok(StatusCode::NO_CONTENT)
}

pub(super) fn check_preferences(
    body: &str,
) -> Result<serde_json::Map<String, serde_json::Value>, Failure> {
    match serde_json::from_str(body) {
        Ok(serde_json::Value::Object(values)) if body.len() <= 4096 => Ok(values),
        _ => Err((StatusCode::BAD_REQUEST, "Invalid editor preferences".into())),
    }
}

pub(super) fn save_preferences(session: &Session, body: &str) -> Result<(), Failure> {
    let dir = &session.root.join(".texium");
    fs::create_dir_all(dir).map_err(error)?;
    if !fs::symlink_metadata(dir).map_err(error)?.is_dir() {
        return Err((StatusCode::FORBIDDEN, "Invalid settings directory".into()));
    }
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(error)?;
    file.write_all(body.as_bytes()).map_err(error)?;
    file.persist(dir.join("editor.json")).map_err(error)?;
    Ok(())
}

pub(super) async fn source(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Failure> {
    let text = read_source(session.root.join(selected(&session, &headers)?)).map_err(error)?;
    Ok(([(header::ETAG, revision(&text))], text))
}

/// Save a source. `?automatic` lets the save join the newest history version.
pub(super) async fn save(
    Extension(session): Extension<Arc<Session>>,
    signed: super::Signed,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
    body: String,
) -> Result<impl IntoResponse, Failure> {
    let path = selected(&session, &headers)?;
    let author = signed.map(|Extension(author)| (author.id, author.name));
    // While people edit the file live, a save such as a restored version reaches
    // them as one update, and the file follows two seconds later.
    if super::live::replace(&session, &path, &body, author.clone())? {
        return Ok(([(header::ETAG, revision(&body))], "Saved"));
    }
    let automatic = query.as_deref() == Some("automatic");
    change(session.clone(), headers, path.clone(), move |current| {
        let meta = fs::metadata(session.root.join(&path)).map_err(error)?;
        if meta.permissions().readonly() {
            return Err((StatusCode::FORBIDDEN, "Source is read-only.".into()));
        }
        let text = if current.contains("\r\n") {
            body.replace("\r\n", "\n").replace('\n', "\r\n")
        } else {
            body
        };
        if text.len() > LIMIT {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                "Source exceeds 2 MiB.".into(),
            ));
        }
        if text == current {
            return Ok(([(header::ETAG, revision(&text))], "Saved"));
        }
        let mut temp = tempfile::NamedTempFile::new_in(session.root.join(&path).parent().unwrap())
            .map_err(error)?;
        temp.write_all(text.as_bytes()).map_err(error)?;
        temp.as_file()
            .set_permissions(meta.permissions())
            .map_err(error)?;
        temp.as_file().sync_all().map_err(error)?;
        let authors: Vec<_> = author.into_iter().collect();
        history::replace(
            &session.root,
            &path,
            &current,
            &text,
            temp,
            automatic,
            &authors,
        )
        .map_err(|err| error(format!("Could not save {path} with version history: {err}")))?;
        *session.preview.lock().map_err(error)? = None;
        Ok(([(header::ETAG, revision(&text))], "Saved"))
    })
    .await
}
