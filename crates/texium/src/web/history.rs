//! Previous contents of saved source files, scoped to the project-relative path.
use super::{error, read_source, revision, selected, Failure, Session};
use axum::{
    extract::Path,
    http::{HeaderMap, StatusCode},
    Extension,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

const KEEP: usize = 200;
// Overleaf groups updates less than five minutes apart into one version
// (TIME_BETWEEN_DISTINCT_UPDATES in its project-history service).
const MERGE_WINDOW: u64 = 5 * 60 * 1000;

fn directory(root: &std::path::Path, path: &str, create: bool) -> io::Result<Option<PathBuf>> {
    let key = format!("{:x}", Sha256::digest(path.as_bytes()));
    let mut dir = root.to_owned();
    for component in [".texium", "history", &key] {
        dir.push(component);
        if create {
            match fs::create_dir(&dir) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e),
            }
        }
        match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err(io::Error::other("Invalid history directory.")),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        }
    }
    Ok(Some(dir))
}

fn versions(dir: &std::path::Path) -> io::Result<Vec<u64>> {
    let mut ids = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        if let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_suffix(".snapshot"))
            .and_then(|s| s.parse::<u64>().ok())
        {
            if name == format!("{id}.snapshot").as_str() {
                ids.push(id);
            }
        }
    }
    ids.sort_unstable_by(|a, b| b.cmp(a));
    Ok(ids)
}

// An automatic save joins the newest version if that version is recent, has no
// label, and nothing outside the editor changed the file since the last save.
fn joins(dir: &std::path::Path, newest: u64, now: u64, current: &str) -> bool {
    now.saturating_sub(newest) < MERGE_WINDOW
        && read_source(dir.join(format!("{newest}.label"))).map_or(true, |label| label.is_empty())
        && read_source(dir.join("saved")).is_ok_and(|saved| saved == revision(current))
}

// Make the old source durable before replacing it. Only prune the oldest
// version once the new source has actually been installed.
pub(super) fn replace(
    root: &std::path::Path,
    path: &str,
    current: &str,
    next: &str,
    source: tempfile::NamedTempFile,
    automatic: bool,
    authors: &[(i64, String)],
) -> io::Result<()> {
    let dir = directory(root, path, true)?
        .ok_or_else(|| io::Error::other("History directory unavailable."))?;
    let ids = versions(&dir)?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(io::Error::other)?
        .as_millis() as u64;
    if automatic && ids.first().is_some_and(|id| joins(&dir, *id, now, current)) {
        source.persist(root.join(path)).map_err(|e| e.error)?;
        record(&dir, next);
        add_authors(&dir, authors);
        return Ok(());
    }
    let id = now.max(ids.first().copied().unwrap_or_default().saturating_add(1));
    let mut file = tempfile::NamedTempFile::new_in(&dir)?;
    file.write_all(current.as_bytes())?;
    file.as_file().sync_all()?;
    let snapshot = dir.join(format!("{id}.snapshot"));
    file.persist_noclobber(&snapshot)?;
    if let Err(failure) = source.persist(root.join(path)) {
        let _ = fs::remove_file(&snapshot);
        return Err(failure.error);
    }
    record(&dir, next);
    // The authors of the replaced text go with its snapshot. The new text starts a version.
    let _ = fs::rename(dir.join(AUTHORS), dir.join(format!("{id}.authors")));
    add_authors(&dir, authors);
    for old in ids.iter().skip(KEEP - 1) {
        if let Err(err) = fs::remove_file(dir.join(format!("{old}.snapshot"))) {
            eprintln!("Could not prune old history for {path}: {err}");
        } else {
            let _ = fs::remove_file(dir.join(format!("{old}.label")));
            let _ = fs::remove_file(dir.join(format!("{old}.authors")));
        }
    }
    Ok(())
}

/// Who saved the open version of a file. A snapshot keeps the list as `ID.authors`.
const AUTHORS: &str = "authors";

fn read_authors(file: &std::path::Path) -> Vec<Value> {
    read_source(file)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn add_authors(dir: &std::path::Path, added: &[(i64, String)]) {
    let file = dir.join(AUTHORS);
    let mut authors = read_authors(&file);
    let before = authors.len();
    for (id, name) in added {
        if !authors.iter().any(|known| known["id"] == *id) {
            authors.push(json!({"id": id, "name": name}));
        }
    }
    if authors.len() == before {
        return;
    }
    if let Err(err) = fs::write(file, Value::from(authors).to_string()) {
        eprintln!("Could not record the author of a version: {err}");
    }
}

// Remember what the editor wrote. Without this record the next save starts a new version.
fn record(dir: &std::path::Path, text: &str) {
    if let Err(err) = fs::write(dir.join("saved"), revision(text)) {
        eprintln!("Could not record the saved revision: {err}");
    }
}

pub(super) async fn list(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
) -> Result<String, Failure> {
    let path = selected(&session, &headers)?;
    tokio::task::spawn_blocking(move || {
        let Some(dir) = directory(&session.root, &path, false).map_err(error)? else {
            return Ok("[]".to_owned());
        };
        Ok(serde_json::json!(versions(&dir).map_err(error)?).to_string())
    })
    .await
    .map_err(error)?
}

/// Every saved version of every indexed source, newest first, as one project timeline.
pub(super) async fn project(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
) -> Result<String, Failure> {
    let files = {
        let tree = session.tree.lock().map_err(error)?;
        tree.check(&headers)?;
        tree.files.clone()
    };
    tokio::task::spawn_blocking(move || {
        let mut entries = Vec::new();
        for (index, path) in files.iter().enumerate() {
            if let Some(dir) = directory(&session.root, path, false).map_err(error)? {
                let ids = versions(&dir).map_err(error)?;
                // A version shows the text after its save: the next newer snapshot,
                // or the file itself. Its authors are those of that text.
                for (n, id) in ids.iter().enumerate() {
                    let shown = match n {
                        0 => dir.join(AUTHORS),
                        _ => dir.join(format!("{}.authors", ids[n - 1])),
                    };
                    let mut entry = json!({"id": id, "file": index, "path": path,
                        "authors": read_authors(&shown)});
                    if n + 1 == ids.len() {
                        entry["oldestAuthors"] =
                            read_authors(&dir.join(format!("{id}.authors"))).into();
                    }
                    entries.push(entry);
                }
            }
        }
        let key = |entry: &Value| {
            (
                entry["id"].as_u64(),
                std::cmp::Reverse(entry["file"].as_u64()),
            )
        };
        entries.sort_unstable_by_key(|entry| std::cmp::Reverse(key(entry)));
        let list = entries;
        Ok(serde_json::Value::from(list).to_string())
    })
    .await
    .map_err(error)?
}

pub(super) async fn snapshot(
    Extension(session): Extension<Arc<Session>>,
    Path(id): Path<u64>,
    headers: HeaderMap,
) -> Result<String, Failure> {
    let path = selected(&session, &headers)?;
    tokio::task::spawn_blocking(move || {
        let missing = || {
            (
                StatusCode::NOT_FOUND,
                "This version is no longer available.".to_owned(),
            )
        };
        let dir = directory(&session.root, &path, false)
            .map_err(error)?
            .ok_or_else(missing)?;
        let file = dir.join(format!("{id}.snapshot"));
        read_source(file.to_str().ok_or_else(missing)?).map_err(|_| missing())
    })
    .await
    .map_err(error)?
}

pub(super) async fn labels(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
) -> Result<String, Failure> {
    let path = selected(&session, &headers)?;
    let mut result = serde_json::Map::new();
    if let Some(dir) = directory(&session.root, &path, false).map_err(error)? {
        for id in versions(&dir).map_err(error)? {
            if let Ok(label) = read_source(dir.join(format!("{id}.label"))) {
                if !label.is_empty() && label.len() <= 320 {
                    result.insert(id.to_string(), label.into());
                }
            }
        }
    }
    Ok(serde_json::Value::Object(result).to_string())
}

pub(super) async fn set_label(
    Extension(session): Extension<Arc<Session>>,
    Path(id): Path<u64>,
    headers: HeaderMap,
    body: String,
) -> Result<(), Failure> {
    let label = body.trim();
    if label.chars().count() > 80 || label.chars().any(char::is_control) {
        return Err((
            StatusCode::BAD_REQUEST,
            "Use a single line of up to 80 characters.".into(),
        ));
    }
    let _guard = session.writer.try_lock().map_err(|_| {
        (
            StatusCode::CONFLICT,
            "Wait for the active operation to finish.".to_string(),
        )
    })?;
    let path = selected(&session, &headers)?;
    let missing = || (StatusCode::NOT_FOUND, "Version unavailable.".to_string());
    let dir = directory(&session.root, &path, false)
        .map_err(error)?
        .ok_or_else(missing)?;
    if !versions(&dir).map_err(error)?.contains(&id) {
        return Err(missing());
    }
    let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(error)?;
    temp.write_all(label.as_bytes()).map_err(error)?;
    temp.persist(dir.join(format!("{id}.label")))
        .map_err(error)?;
    Ok(())
}
