//! One editor per file on a server. Saving writes whole files, so two people
//! typing in one file would lose each other's work. The first to open a file for
//! editing holds it while their editor renews the lease. Live collaboration will
//! replace this.
use super::{error, read_source, revision, selected, Author, Failure, Session, Signed};
use axum::{
    http::{HeaderMap, StatusCode},
    Extension,
};
use serde_json::json;
use std::{
    collections::HashMap,
    sync::Arc,
    time::{Duration, Instant},
};

/// Editors renew every 10 seconds. A lease ends 30 seconds after the last renewal.
pub(super) const LEASE: Duration = Duration::from_secs(30);

pub(super) struct Lease {
    user: i64,
    name: String,
    until: Instant,
}

pub(super) type Leases = HashMap<String, Lease>;

/// Who else is editing a file now, if anyone.
pub(super) fn holder(session: &Session, path: &str, author: &Author) -> Option<String> {
    let leases = session.leases.lock().unwrap_or_else(|e| e.into_inner());
    leases
        .get(path)
        .filter(|lease| lease.user != author.id && lease.until > Instant::now())
        .map(|lease| lease.name.clone())
}

/// Refuse a save while someone else holds the file.
pub(super) fn check(session: &Session, path: &str, signed: &Signed) -> Result<(), Failure> {
    match signed
        .as_ref()
        .and_then(|Extension(author)| holder(session, path, author))
    {
        Some(name) => Err((
            StatusCode::LOCKED,
            format!("{name} is editing this file. Copy your edits, then reload."),
        )),
        None => Ok(()),
    }
}

/// Take or renew the lease of a file. Answers who holds it and the saved revision,
/// so a waiting editor can show the newest text.
pub(super) async fn take(
    Extension(session): Extension<Arc<Session>>,
    Extension(author): Extension<Author>,
    headers: HeaderMap,
) -> Result<String, Failure> {
    let path = selected(&session, &headers)?;
    let editor = {
        let mut leases = session.leases.lock().map_err(error)?;
        let now = Instant::now();
        leases.retain(|_, lease| lease.until > now);
        match leases.get(&path) {
            Some(lease) if lease.user != author.id => Some(lease.name.clone()),
            _ => {
                let lease = Lease {
                    user: author.id,
                    name: author.name.clone(),
                    until: now + LEASE,
                };
                leases.insert(path.clone(), lease);
                None
            }
        }
    };
    let text = read_source(session.root.join(&path)).map_err(error)?;
    Ok(json!({"editor": editor, "revision": revision(&text)}).to_string())
}

/// Give a file back, for example when its editor closes it.
pub(super) async fn release(
    Extension(session): Extension<Arc<Session>>,
    Extension(author): Extension<Author>,
    headers: HeaderMap,
) -> Result<StatusCode, Failure> {
    let path = selected(&session, &headers)?;
    let mut leases = session.leases.lock().map_err(error)?;
    if leases
        .get(&path)
        .is_some_and(|lease| lease.user == author.id)
    {
        leases.remove(&path);
    }
    Ok(StatusCode::NO_CONTENT)
}
