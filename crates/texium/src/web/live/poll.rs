//! One long poll per tab brings everything new: updates to its open files and
//! project events. Browsers allow six connections per site, so a request per
//! file would leave none for anything else.
use super::{client, existing, invalid};
use crate::web::{policy::Role, Failure, Session, Signed};
use axum::{http::HeaderMap, Extension};
use serde_json::{json, Map, Value};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

/// A poll answers after this long without news, before proxies give up.
const WAIT: Duration = Duration::from_secs(25);
const MAX_FILES: usize = 1000;

/// What a tab already has.
struct Known {
    /// The last event it saw. None asks where the events are now.
    since: Option<u64>,
    /// Path, epoch and version of each open file.
    files: Vec<(String, u64, u64)>,
    /// The last state of who is here that it saw, or null for none yet. Leaving
    /// it out asks for no people. Visitors who joined through a viewing link get
    /// none either, as in Overleaf.
    presence: Option<Option<u64>>,
}

fn parse(body: &str) -> Result<(Known, bool), Failure> {
    let wrong = || invalid("Invalid request.");
    let value: Value = serde_json::from_str(body).map_err(|_| wrong())?;
    let files = match &value["files"] {
        Value::Null => Vec::new(),
        Value::Object(files) if files.len() <= MAX_FILES => files
            .iter()
            .map(|(path, at)| {
                let number = |key: &str| at[key].as_u64().ok_or_else(wrong);
                Ok((path.clone(), number("epoch")?, number("version")?))
            })
            .collect::<Result<_, Failure>>()?,
        _ => return Err(wrong()),
    };
    let known = Known {
        since: value["since"].as_u64(),
        files,
        presence: value.get("presence").map(Value::as_u64),
    };
    Ok((known, value["wait"] != false))
}

/// Updates for each file that has some. `gone` tells the tab to load it again.
fn updates(
    session: &Session,
    files: &[(String, u64, u64)],
    review: bool,
) -> Result<Map<String, Value>, Failure> {
    let mut found = Map::new();
    for (path, epoch, version) in files {
        let Ok(document) = existing(session, path, *epoch) else {
            found.insert(path.clone(), json!({"gone": true}));
            continue;
        };
        let mut document = document.lock().map_err(crate::web::error)?;
        document.touched = Instant::now();
        match document.since(*version) {
            None => {
                found.insert(path.clone(), json!({"gone": true}));
            }
            Some(updates) if !updates.is_empty() => {
                let list: Vec<_> = updates
                    .iter()
                    .map(|u| json!({"changes": u.changes, "clientID": u.client}))
                    .collect();
                let mut news = json!({"updates": list});
                if review {
                    news["suggestions"] = json!(super::suggestions::locate(
                        crate::web::changes::for_file(&session.root, path)?,
                        document.text()
                    ));
                }
                found.insert(path.clone(), news);
            }
            Some(_) => {}
        }
    }
    Ok(found)
}

/// The news for a tab, and whether there is any.
fn look(session: &Session, known: &Known, review: bool) -> Result<(Value, bool), Failure> {
    // Don't tell tabs to reload a file until Git has finished updating both
    // the working tree and the live document epochs.
    let Ok(_editing) = session.git_operation.try_read() else {
        return Ok((
            json!({"next":known.since.unwrap_or_else(||session.events.current()),"events":[],"files":{}}),
            false,
        ));
    };
    let files = updates(session, &known.files, review)?;
    let mut news = !files.is_empty() || known.since.is_none();
    // Without `since`, a tab has just loaded the project and starts from here.
    let (next, events, reload) = match known.since.map(|since| session.events.since(since)) {
        None => (session.events.current(), Vec::new(), false),
        Some(None) => (session.events.current(), Vec::new(), true),
        Some(Some((next, events))) => (next, events, false),
    };
    news |= reload || !events.is_empty();
    let mut answer = json!({"next": next, "events": events, "files": files, "reload": reload});
    // After the files, so each cursor is in a text that the tab has or gets next.
    if let Some((revision, people)) = known.presence.and_then(|at| session.presence.news(at)) {
        answer["presence"] = revision.into();
        answer["people"] = people.into();
        news = true;
    }
    Ok((answer, news))
}

/// Answers at once when the tab lacks something, and otherwise waits for news.
/// `"wait": false` never waits, which suits tabs in the background.
pub(in crate::web) async fn poll(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    headers: HeaderMap,
    body: String,
) -> Result<String, Failure> {
    let (mut known, wait) = parse(&body)?;
    let user = signed.as_ref().map(|Extension(author)| author.id);
    let review = !signed.is_some_and(|Extension(author)| author.role == Role::Restricted);
    if !review {
        known.presence = None;
    }
    if let Some(client) = client(&headers) {
        session.presence.seen(client, user);
    }
    let end = tokio::time::Instant::now() + WAIT;
    loop {
        let news = session.events.news.notified();
        tokio::pin!(news);
        // Listen before looking, so nothing slips past in between.
        news.as_mut().enable();
        let (answer, found) = look(&session, &known, review)?;
        if found || !wait {
            return Ok(answer.to_string());
        }
        if tokio::time::timeout_at(end, news).await.is_err() {
            return Ok(look(&session, &known, review)?.0.to_string());
        }
    }
}
