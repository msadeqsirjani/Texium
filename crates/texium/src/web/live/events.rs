//! Changes to a project that every open editor should see at once: the file
//! tree, shared settings, comments, the project name and who may do what.
//! Editors wait for them with one long poll per tab.
use super::super::{error, Failure, Session};
use axum::{extract::RawQuery, http::HeaderMap, Extension};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::Notify;

/// Editors further behind than this reload the project.
const KEEP: usize = 200;

#[derive(Default)]
pub(in crate::web) struct Events {
    log: Mutex<(u64, VecDeque<(u64, Value)>)>,
    changed: Notify,
}

impl Events {
    /// Record an event. `headers` name the tab that caused it, which ignores it.
    pub(in crate::web) fn emit(&self, mut event: Value, headers: Option<&HeaderMap>) {
        if let Some(client) = headers
            .and_then(|headers| headers.get("x-texium-client"))
            .and_then(|value| value.to_str().ok())
            .filter(|client| client.len() <= 64)
        {
            event["client"] = client.into();
        }
        let mut log = self.log.lock().unwrap_or_else(|e| e.into_inner());
        log.0 += 1;
        let number = log.0;
        log.1.push_back((number, event));
        while log.1.len() > KEEP {
            log.1.pop_front();
        }
        drop(log);
        self.changed.notify_waiters();
    }

    /// Events after `since`, and the number to ask from next. None when the
    /// caller fell too far behind.
    fn since(&self, since: u64) -> Option<(u64, Vec<Value>)> {
        let log = self.log.lock().unwrap_or_else(|e| e.into_inner());
        let oldest = log.1.front().map_or(log.0 + 1, |(number, _)| *number);
        if since > log.0 || (since + 1 < oldest && since != 0 && !log.1.is_empty()) {
            return None;
        }
        let list = log
            .1
            .iter()
            .filter(|(number, _)| *number > since)
            .map(|(_, event)| event.clone())
            .collect();
        Some((log.0, list))
    }
}

/// Without `since`, answers at once with the current number. With it, waits up
/// to 25 seconds for events after it.
pub(in crate::web) async fn wait(
    Extension(session): Extension<Arc<Session>>,
    RawQuery(raw): RawQuery,
) -> Result<String, Failure> {
    let since = raw
        .as_deref()
        .and_then(|query| query.strip_prefix("since="))
        .and_then(|number| number.parse::<u64>().ok());
    let events = &session.events;
    let Some(since) = since else {
        let current = events.log.lock().map_err(error)?.0;
        return Ok(json!({"next": current, "events": []}).to_string());
    };
    let waiting = events.changed.notified();
    tokio::pin!(waiting);
    waiting.as_mut().enable();
    let reload = || json!({"next": 0, "reload": true}).to_string();
    let Some((next, list)) = events.since(since) else {
        return Ok(reload());
    };
    if !list.is_empty() {
        return Ok(json!({"next": next, "events": list}).to_string());
    }
    let _ = tokio::time::timeout(Duration::from_secs(25), waiting).await;
    let Some((next, list)) = events.since(since) else {
        return Ok(reload());
    };
    Ok(json!({"next": next, "events": list}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_keep_their_order_and_their_tab() {
        let events = Events::default();
        assert_eq!(events.since(0), Some((0, vec![])));
        let mut headers = HeaderMap::new();
        headers.insert("x-texium-client", "tab".parse().unwrap());
        events.emit(json!({"type": "tree"}), Some(&headers));
        events.emit(json!({"type": "comments"}), None);
        let (next, list) = events.since(1).unwrap();
        assert_eq!((next, list), (2, vec![json!({"type": "comments"})]));
        assert_eq!(events.since(0).unwrap().1[0]["client"], "tab");
        assert!(events.since(5).is_none());
        for _ in 0..KEEP + 5 {
            events.emit(json!({}), None);
        }
        assert!(events.since(1).is_none());
    }
}
