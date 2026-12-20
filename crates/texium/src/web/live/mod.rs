//! Live editing: everyone with a file open edits the same text. Clients push
//! updates and pull those of others; the server keeps the text and writes it to
//! disk two seconds after the first unsaved update. See docs/live-collaboration.md.
mod changes;
mod document;
mod events;
mod poll;
mod presence;

pub(super) use changes::replace_all;
use document::{Document, Pushed, Update};
pub(super) use events::Events;
pub(super) use poll::poll;
pub(super) use presence::Presence;

use super::{error, history, read_source, revision, Failure, Session, Signed};
use axum::{
    extract::RawQuery,
    http::{HeaderMap, StatusCode},
    Extension,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

pub(super) type Documents = Mutex<HashMap<String, Arc<Mutex<Document>>>>;

/// Edits reach the disk this long after the first one, as with autosave.
const WRITE_DELAY: Duration = Duration::from_secs(2);

fn gone() -> Failure {
    (
        StatusCode::GONE,
        "This file changed outside the editor. Reload it to continue.".into(),
    )
}

fn invalid(message: impl Into<String>) -> Failure {
    (StatusCode::BAD_REQUEST, message.into())
}

fn query(raw: Option<&str>) -> HashMap<String, String> {
    raw.unwrap_or_default()
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .map(|(key, value)| (key.to_owned(), percent_decode(value)))
        .collect()
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => match u8::from_str_radix(&text[i + 1..i + 3], 16) {
                Ok(byte) => {
                    out.push(byte);
                    i += 3;
                    continue;
                }
                Err(_) => out.push(b'%'),
            },
            b'+' => out.push(b' '),
            byte => out.push(byte),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The tab behind a request.
fn client(headers: &HeaderMap) -> Option<&str> {
    headers
        .get("x-texium-client")
        .and_then(|value| value.to_str().ok())
        .filter(|client| !client.is_empty() && client.len() <= 64)
}

/// The indexed source file that a request names. Live requests name files by
/// path, so a change to the file tree does not break them.
fn source_path(session: &Session, path: &str) -> Result<String, Failure> {
    let tree = session.tree.lock().map_err(error)?;
    tree.files
        .iter()
        .find(|file| *file == path)
        .cloned()
        .ok_or((StatusCode::NOT_FOUND, "Unknown file".into()))
}

/// Epochs count from the current time, so a restarted server never reuses one
/// and takes the edits of an old document for a new one.
pub(super) fn first_epoch() -> AtomicU64 {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    AtomicU64::new(now.map_or(0, |time| time.as_millis() as u64))
}

/// Documents nobody has used for this long leave memory once they are on disk.
const IDLE: Duration = Duration::from_secs(10 * 60);

/// The live document of a file, read from disk the first time.
fn open(session: &Session, path: &str) -> Result<Arc<Mutex<Document>>, Failure> {
    let mut documents = session.live.lock().map_err(error)?;
    documents.retain(|_, document| {
        document
            .lock()
            .map_or(true, |d| d.dirty || d.touched.elapsed() < IDLE)
    });
    if let Some(document) = documents.get(path) {
        document.lock().map_err(error)?.touched = std::time::Instant::now();
        return Ok(document.clone());
    }
    let disk = read_source(session.root.join(path)).map_err(error)?;
    let epoch = session.epochs.fetch_add(1, Ordering::Relaxed) + 1;
    let document = Arc::new(Mutex::new(Document::new(epoch, &disk, revision(&disk))));
    documents.insert(path.to_owned(), document.clone());
    Ok(document)
}

fn existing(session: &Session, path: &str, epoch: u64) -> Result<Arc<Mutex<Document>>, Failure> {
    let documents = session.live.lock().map_err(error)?;
    let document = documents.get(path).cloned().ok_or_else(gone)?;
    if document.lock().map_err(error)?.epoch != epoch {
        return Err(gone());
    }
    Ok(document)
}

/// Move the cursors in a file along with its updates after `version`. The caller
/// holds the document, so cursors and text never disagree.
fn shift_cursors(session: &Session, path: &str, document: &Document, version: u64) {
    let updates = document.since(version).unwrap_or_default();
    session
        .presence
        .shift(path, document.version(), |position| {
            moved(&updates, position)
        });
}

fn moved(updates: &[Arc<Update>], position: usize) -> usize {
    updates.iter().fold(position, |position, update| {
        changes::map_position(&update.changes, position)
    })
}

/// Where someone's cursor is, when they move it without typing.
pub(super) async fn cursor(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    headers: HeaderMap,
    body: String,
) -> Result<StatusCode, Failure> {
    let wrong = || invalid("Invalid request.");
    let value: Value = serde_json::from_str(&body).map_err(|_| wrong())?;
    let number = |key: &str| value[key].as_u64().ok_or_else(wrong);
    let client = client(&headers).ok_or_else(wrong)?;
    let path = source_path(&session, value["path"].as_str().unwrap_or_default())?;
    let document = existing(&session, &path, number("epoch")?)?;
    {
        let document = document.lock().map_err(error)?;
        let missed = document.since(number("version")?).ok_or_else(gone)?;
        let position =
            moved(&missed, number("position")? as usize).min(changes::utf16_len(document.text()));
        let author = signed.map(|Extension(author)| (author.id, author.name));
        session
            .presence
            .place(client, author, &path, position, document.version());
    }
    session.events.news.notify_waiters();
    Ok(StatusCode::NO_CONTENT)
}

/// A tab closes. Others stop seeing it at once.
pub(super) async fn leave(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    headers: HeaderMap,
) -> StatusCode {
    if let Some(client) = client(&headers) {
        let user = signed.map(|Extension(author)| author.id);
        session.presence.leave(client, user);
        session.events.news.notify_waiters();
    }
    StatusCode::NO_CONTENT
}

/// The text and version of a file, to start editing it.
pub(super) async fn document(
    Extension(session): Extension<Arc<Session>>,
    RawQuery(raw): RawQuery,
) -> Result<String, Failure> {
    let path = source_path(
        &session,
        query(raw.as_deref()).get("path").map_or("", String::as_str),
    )?;
    let document = tokio::task::spawn_blocking(move || open(&session, &path))
        .await
        .map_err(error)??;
    let document = document.lock().map_err(error)?;
    Ok(
        json!({"epoch": document.epoch, "version": document.version(), "text": document.text()})
            .to_string(),
    )
}

/// Accept updates made at the current version. An older version gets
/// `{"ok": false}`, so the client pulls, rebases and pushes again.
pub(super) async fn push(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    headers: HeaderMap,
    body: String,
) -> Result<String, Failure> {
    let value: Value = serde_json::from_str(&body).map_err(|_| invalid("Invalid request."))?;
    let path = source_path(&session, value["path"].as_str().unwrap_or_default())?;
    let epoch = value["epoch"]
        .as_u64()
        .ok_or_else(|| invalid("Invalid request."))?;
    let version = value["version"]
        .as_u64()
        .ok_or_else(|| invalid("Invalid request."))?;
    let updates = value["updates"]
        .as_array()
        .filter(|updates| !updates.is_empty() && updates.len() <= 1000)
        .ok_or_else(|| invalid("Invalid request."))?
        .iter()
        .map(|update| {
            let client = update["clientID"]
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 64);
            Ok(Update {
                changes: update["changes"].clone(),
                client: client
                    .ok_or_else(|| invalid("Invalid request."))?
                    .to_owned(),
            })
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let author = signed.map(|Extension(author)| (author.id, author.name));
    let document = existing(&session, &path, epoch)?;
    let pushed = {
        let mut document = document.lock().map_err(error)?;
        // Checked under the lock: the last write comes after it, or sees these edits.
        if super::stop::stopping() {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                "The server is stopping.".into(),
            ));
        }
        document.touched = std::time::Instant::now();
        let pushed = document
            .push(version, updates, author.clone())
            .map_err(invalid)?;
        if let Pushed::Accepted(now) = pushed {
            shift_cursors(&session, &path, &document, version);
            // The cursor of the person who typed comes after their own edit.
            if let (Some(client), Some(at)) = (client(&headers), value["cursor"].as_u64()) {
                let at = (at as usize).min(changes::utf16_len(document.text()));
                session.presence.place(client, author, &path, at, now);
            }
        }
        if document.dirty && !document.scheduled {
            document.scheduled = true;
            schedule(session.clone(), path, WRITE_DELAY);
        }
        pushed
    };
    session.events.news.notify_waiters();
    Ok(match pushed {
        Pushed::Accepted(version) => json!({"ok": true, "version": version}),
        Pushed::Behind => json!({"ok": false}),
    }
    .to_string())
}

fn schedule(session: Arc<Session>, path: String, delay: Duration) {
    tokio::spawn(async move {
        tokio::time::sleep(delay).await;
        let (writing, file) = (session.clone(), path.clone());
        let busy = tokio::task::spawn_blocking(move || {
            let Ok(_writer) = writing.writer.try_lock() else {
                return true;
            };
            if let Err((_, message)) = write(&writing, &file, true) {
                eprintln!("Could not save {file}: {message}");
            }
            false
        })
        .await
        .unwrap_or(false);
        // A save or build holds the writer. Try again shortly.
        if busy {
            schedule(session, path, Duration::from_secs(1));
        }
    });
}

/// Write one live document to disk. The caller holds the session's writer.
/// `automatic` lets the write join the newest history version.
fn write(session: &Session, path: &str, automatic: bool) -> Result<(), Failure> {
    let Some(document) = session.live.lock().map_err(error)?.get(path).cloned() else {
        return Ok(());
    };
    let mut document = document.lock().map_err(error)?;
    document.scheduled = false;
    if !document.dirty {
        return Ok(());
    }
    let file = session.root.join(path);
    let current = read_source(&file).map_err(error)?;
    if revision(&current) != document.saved {
        // Someone changed the file outside the editor. Their version wins, and
        // editors load it again.
        drop(document);
        forget(session, path);
        return Err((StatusCode::CONFLICT, "the file changed on disk".into()));
    }
    let next = document.file_text();
    let meta = fs::metadata(&file).map_err(error)?;
    let mut temp =
        tempfile::NamedTempFile::new_in(file.parent().unwrap_or(&session.root)).map_err(error)?;
    temp.write_all(next.as_bytes()).map_err(error)?;
    temp.as_file()
        .set_permissions(meta.permissions())
        .map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    history::replace(
        &session.root,
        path,
        &current,
        &next,
        temp,
        automatic,
        &document.authors,
    )
    .map_err(error)?;
    document.saved = revision(&next);
    document.authors.clear();
    document.dirty = false;
    *session.preview.lock().map_err(error)? = None;
    Ok(())
}

/// Write the live documents now, when an editor leaves or saves on purpose.
pub(super) async fn write_now(
    Extension(session): Extension<Arc<Session>>,
    body: String,
) -> Result<&'static str, Failure> {
    // `{"version": true}` starts a new history version, as a restore does.
    let fresh = serde_json::from_str::<Value>(&body).is_ok_and(|value| value["version"] == true);
    tokio::task::spawn_blocking(move || {
        // A build can hold the writer for a while. Wait for it, up to a point.
        for _ in 0..100 {
            if let Ok(_writer) = session.writer.try_lock() {
                return write_every(&session, !fresh);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        Err((
            StatusCode::CONFLICT,
            "A save or build is in progress.".into(),
        ))
    })
    .await
    .map_err(error)??;
    Ok("{}")
}

/// Write every live document, for example before a build. The caller holds the writer.
pub(super) fn write_all(session: &Session) -> Result<(), Failure> {
    write_every(session, true)
}

fn write_every(session: &Session, automatic: bool) -> Result<(), Failure> {
    let paths: Vec<String> = session
        .live
        .lock()
        .map_err(error)?
        .keys()
        .cloned()
        .collect();
    // One file that cannot be written must not keep the others from the disk.
    let mut result = Ok(());
    for path in paths {
        match write(session, &path, automatic) {
            Ok(()) | Err((StatusCode::CONFLICT, _)) => {}
            failed => result = failed,
        }
    }
    result
}

/// End the live documents of a file or folder. Their editors load the file again.
pub(super) fn forget(session: &Session, path: &str) {
    let mut documents = session.live.lock().unwrap_or_else(|e| e.into_inner());
    let prefix = format!("{path}/");
    documents.retain(|file, _| file != path && !file.starts_with(&prefix));
    drop(documents);
    session.events.news.notify_waiters();
}

/// Apply a whole new text to a live file, such as a restored version. Returns
/// false when nobody edits the file live, so the caller saves it as before.
pub(super) fn replace(
    session: &Arc<Session>,
    path: &str,
    text: &str,
    author: Option<(i64, String)>,
) -> Result<bool, Failure> {
    let Some(document) = session.live.lock().map_err(error)?.get(path).cloned() else {
        return Ok(false);
    };
    let mut document = document.lock().map_err(error)?;
    let text = text.replace("\r\n", "\n");
    let update = Update {
        changes: replace_all(document.text(), &text),
        client: "server".into(),
    };
    let version = document.version();
    document
        .push(version, vec![update], author)
        .map_err(invalid)?;
    shift_cursors(session, path, &document, version);
    if document.dirty && !document.scheduled {
        document.scheduled = true;
        schedule(session.clone(), path.to_owned(), WRITE_DELAY);
    }
    drop(document);
    session.events.news.notify_waiters();
    Ok(true)
}
