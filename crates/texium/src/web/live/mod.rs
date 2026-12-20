//! Live editing: everyone with a file open edits the same text. Clients push
//! updates and pull those of others; the server keeps the text and writes it to
//! disk two seconds after the first unsaved update. See docs/live-collaboration.md.
mod changes;
mod document;
mod events;

pub(super) use changes::replace_all;
use document::{Document, Pushed, Update};
pub(super) use events::{wait as events, Events};

use super::{error, history, read_source, revision, Failure, Session, Signed};
use axum::{extract::RawQuery, http::StatusCode, Extension};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    sync::{atomic::Ordering, Arc, Mutex},
    time::Duration,
};

pub(super) type Documents = Mutex<HashMap<String, Arc<Mutex<Document>>>>;

/// Edits reach the disk this long after the first one, as with autosave.
const WRITE_DELAY: Duration = Duration::from_secs(2);
/// A pull answers after this long without news, before proxies give up.
const PULL_WAIT: Duration = Duration::from_secs(25);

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

/// Documents nobody has used for this long leave memory once they are on disk.
const IDLE: Duration = Duration::from_secs(10 * 60);

/// The live document of a file, read from disk the first time.
fn open(session: &Session, path: &str) -> Result<Arc<Mutex<Document>>, Failure> {
    let mut documents = session.live.lock().map_err(error)?;
    documents.retain(|_, document| {
        document.lock().map_or(true, |d| {
            d.dirty || d.pullers > 0 || d.touched.elapsed() < IDLE
        })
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
        document.touched = std::time::Instant::now();
        let pushed = document.push(version, updates, author).map_err(invalid)?;
        if document.dirty && !document.scheduled {
            document.scheduled = true;
            schedule(session.clone(), path, WRITE_DELAY);
        }
        pushed
    };
    Ok(match pushed {
        Pushed::Accepted(version) => json!({"ok": true, "version": version}),
        Pushed::Behind => json!({"ok": false}),
    }
    .to_string())
}

/// Updates after a version. Waits up to 25 seconds when there are none yet.
pub(super) async fn pull(
    Extension(session): Extension<Arc<Session>>,
    RawQuery(raw): RawQuery,
) -> Result<String, Failure> {
    let query = query(raw.as_deref());
    let number = |key: &str| query.get(key).and_then(|text| text.parse::<u64>().ok());
    let (epoch, version) = number("epoch")
        .zip(number("version"))
        .ok_or_else(|| invalid("Invalid request."))?;
    let path = source_path(&session, query.get("path").map_or("", String::as_str))?;
    let document = existing(&session, &path, epoch)?;
    let _waiting = Puller::new(&document)?;
    let notify = document.lock().map_err(error)?.changed.clone();
    let waiting = notify.notified();
    tokio::pin!(waiting);
    {
        let document = document.lock().map_err(error)?;
        let updates = document.since(version).ok_or_else(gone)?;
        if !updates.is_empty() {
            return Ok(answer(&updates));
        }
        // Listen before the lock opens, so no update slips past.
        waiting.as_mut().enable();
    }
    let _ = tokio::time::timeout(PULL_WAIT, waiting).await;
    let document = existing(&session, &path, epoch)?;
    let updates = document
        .lock()
        .map_err(error)?
        .since(version)
        .ok_or_else(gone)?;
    Ok(answer(&updates))
}

/// Counts a waiting pull while it lasts, so its document stays in memory.
struct Puller(Arc<Mutex<Document>>);

impl Puller {
    fn new(document: &Arc<Mutex<Document>>) -> Result<Self, Failure> {
        let mut locked = document.lock().map_err(error)?;
        locked.pullers += 1;
        locked.touched = std::time::Instant::now();
        drop(locked);
        Ok(Self(document.clone()))
    }
}

impl Drop for Puller {
    fn drop(&mut self) {
        if let Ok(mut document) = self.0.lock() {
            document.pullers -= 1;
            document.touched = std::time::Instant::now();
        }
    }
}

fn answer(updates: &[Arc<Update>]) -> String {
    let list: Vec<Value> = updates
        .iter()
        .map(|update| json!({"changes": update.changes, "clientID": update.client}))
        .collect();
    json!({"updates": list}).to_string()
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
    for path in paths {
        match write(session, &path, automatic) {
            Err((StatusCode::CONFLICT, _)) => {}
            other => other?,
        }
    }
    Ok(())
}

/// End the live documents of a file or folder. Their editors load the file again.
pub(super) fn forget(session: &Session, path: &str) {
    let mut documents = session.live.lock().unwrap_or_else(|e| e.into_inner());
    let prefix = format!("{path}/");
    documents.retain(|file, document| {
        let keep = file != path && !file.starts_with(&prefix);
        if !keep {
            if let Ok(document) = document.lock() {
                document.changed.notify_waiters();
            }
        }
        keep
    });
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
    if document.dirty && !document.scheduled {
        document.scheduled = true;
        schedule(session.clone(), path.to_owned(), WRITE_DELAY);
    }
    Ok(true)
}
