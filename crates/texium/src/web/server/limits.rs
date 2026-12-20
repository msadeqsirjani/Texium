//! Count recent attempts in memory. A restart clears the counts.
use std::{collections::HashMap, sync::Mutex};

#[derive(Default)]
pub struct Limits(Mutex<HashMap<String, (i64, u32)>>);

impl Limits {
    /// Record an attempt. False when `key` used all `points` in the current window.
    pub fn take(&self, key: &str, points: u32, seconds: i64, now: i64) -> bool {
        let mut counts = self.0.lock().unwrap_or_else(|e| e.into_inner());
        // Keys come from requests, so drop finished windows before they pile up.
        if counts.len() > 10_000 {
            counts.retain(|_, (end, _)| *end > now);
        }
        let (end, used) = counts.entry(key.to_owned()).or_insert((now + seconds, 0));
        if *end <= now {
            (*end, *used) = (now + seconds, 0);
        }
        *used = used.saturating_add(1);
        *used <= points
    }

    pub fn clear(&self, key: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_fill_expire_and_clear() {
        let limits = Limits::default();
        assert!((0..10).all(|_| limits.take("a", 10, 120, 1000)));
        assert!(!limits.take("a", 10, 120, 1119));
        assert!(limits.take("b", 10, 120, 1119));
        assert!(limits.take("a", 10, 120, 1120));
        assert!((0..10).any(|_| !limits.take("a", 5, 120, 1121)));
        limits.clear("a");
        assert!(limits.take("a", 1, 120, 1121));
    }
}
