//! Changes to a project that every open editor should see at once: the file
//! tree, shared settings, comments, the project name and who may do what.
//! They travel with the long poll of each tab (poll.rs).
use axum::http::HeaderMap;
use serde_json::Value;
use std::{collections::VecDeque, sync::Mutex};
use tokio::sync::Notify;

/// Editors further behind than this reload the project.
const KEEP: usize = 200;

#[derive(Default)]
pub(in crate::web) struct Events {
    log: Mutex<(u64, VecDeque<(u64, Value)>)>,
    /// Wakes every waiting tab: for events, updates to live files and cursors.
    pub(super) news: Notify,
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
        self.news.notify_waiters();
    }

    pub(super) fn current(&self) -> u64 {
        self.log.lock().unwrap_or_else(|e| e.into_inner()).0
    }

    /// Events after `since`, and the number to ask from next. None when the
    /// caller fell too far behind.
    pub(super) fn since(&self, since: u64) -> Option<(u64, Vec<Value>)> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
