//! One long poll per tab brings everything new: updates to its open files and
//! project events. Browsers allow six connections per site, so a request per
//! file would leave none for anything else.
use super::{existing, invalid};
use crate::web::{Failure, Session};
use axum::Extension;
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
    let since = value["since"].as_u64();
    Ok((Known { since, files }, value["wait"] != false))
}

/// Updates for each file that has some. `gone` tells the tab to load it again.
fn updates(session: &Session, files: &[(String, u64, u64)]) -> Map<String, Value> {
    let mut found = Map::new();
    for (path, epoch, version) in files {
        let updates = existing(session, path, *epoch).ok().and_then(|document| {
            let mut document = document.lock().ok()?;
            document.touched = Instant::now();
            document.since(*version)
        });
        match updates {
            None => {
                found.insert(path.clone(), json!({"gone": true}));
            }
            Some(updates) if !updates.is_empty() => {
                let list: Vec<_> = updates
                    .iter()
                    .map(|u| json!({"changes": u.changes, "clientID": u.client}))
                    .collect();
                found.insert(path.clone(), json!({"updates": list}));
            }
            Some(_) => {}
        }
    }
    found
}

/// The news for a tab, and whether there is any.
fn look(session: &Session, known: &Known) -> (Value, bool) {
    let files = updates(session, &known.files);
    let Some(since) = known.since else {
        let next = session.events.current();
        return (json!({"next": next, "events": [], "files": files}), true);
    };
    let Some((next, events)) = session.events.since(since) else {
        let next = session.events.current();
        let answer = json!({"next": next, "events": [], "files": files, "reload": true});
        return (answer, true);
    };
    let news = !files.is_empty() || !events.is_empty();
    (
        json!({"next": next, "events": events, "files": files}),
        news,
    )
}

/// Answers at once when the tab lacks something, and otherwise waits for news.
/// `"wait": false` never waits, which suits tabs in the background.
pub(in crate::web) async fn poll(
    Extension(session): Extension<Arc<Session>>,
    body: String,
) -> Result<String, Failure> {
    let (known, wait) = parse(&body)?;
    let end = tokio::time::Instant::now() + WAIT;
    loop {
        let news = session.events.news.notified();
        tokio::pin!(news);
        // Listen before looking, so nothing slips past in between.
        news.as_mut().enable();
        let (answer, found) = look(&session, &known);
        if found || !wait {
            return Ok(answer.to_string());
        }
        if tokio::time::timeout_at(end, news).await.is_err() {
            return Ok(look(&session, &known).0.to_string());
        }
    }
}
