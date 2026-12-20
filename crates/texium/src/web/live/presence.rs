//! Who has the project open, in which file, and where their cursor is. Nothing
//! here is stored: a tab that stops asking for news is gone after a while.
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::Mutex,
    time::{Duration, Instant},
};

/// Browsers let a tab in the background run only once a minute.
const AWAY: Duration = Duration::from_secs(90);
/// More tabs than this in one project stay unseen.
const MOST: usize = 200;

struct Person {
    /// The account. Tabs of a local session have none.
    user: Option<(i64, String)>,
    path: String,
    /// The cursor, in the text of the file at `version`.
    position: usize,
    version: u64,
    seen: Instant,
}

#[derive(Default)]
struct State {
    /// Grows with every change, so a tab can tell what it has seen.
    revision: u64,
    /// By account and tab, so no one can move or remove the cursor of another.
    people: BTreeMap<(Option<i64>, String), Person>,
}

#[derive(Default)]
pub(in crate::web) struct Presence(Mutex<State>);

impl Presence {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Put the cursor of a tab into a file. A tab is in one file at a time.
    pub(super) fn place(
        &self,
        client: &str,
        user: Option<(i64, String)>,
        path: &str,
        position: usize,
        version: u64,
    ) {
        let mut state = self.state();
        let key = (user.as_ref().map(|(id, _)| *id), client.to_owned());
        if state.people.len() >= MOST && !state.people.contains_key(&key) {
            return;
        }
        state.revision += 1;
        let person = Person {
            user,
            path: path.to_owned(),
            position,
            version,
            seen: Instant::now(),
        };
        state.people.insert(key, person);
    }

    /// Move the cursors of a file along with an edit that led to `version`.
    pub(super) fn shift(&self, path: &str, version: u64, map: impl Fn(usize) -> usize) {
        let mut state = self.state();
        let mut moved = false;
        for person in state.people.values_mut().filter(|p| p.path == path) {
            person.position = map(person.position);
            person.version = version;
            moved = true;
        }
        state.revision += u64::from(moved);
    }

    /// A tab closed.
    pub(super) fn leave(&self, client: &str, user: Option<i64>) {
        let mut state = self.state();
        let left = state.people.remove(&(user, client.to_owned()));
        state.revision += u64::from(left.is_some());
    }

    /// A person lost the project, so none of their tabs stay.
    pub(in crate::web) fn forget(&self, user: i64) {
        let mut state = self.state();
        let before = state.people.len();
        state.people.retain(|(id, _), _| *id != Some(user));
        state.revision += u64::from(state.people.len() != before);
    }

    /// Note that a tab still asks for news.
    pub(super) fn seen(&self, client: &str, user: Option<i64>) {
        if let Some(person) = self.state().people.get_mut(&(user, client.to_owned())) {
            person.seen = Instant::now();
        }
    }

    /// Everyone here, unless the tab has seen this state already.
    pub(super) fn news(&self, known: Option<u64>) -> Option<(u64, Vec<Value>)> {
        let mut state = self.state();
        let before = state.people.len();
        state.people.retain(|_, p| p.seen.elapsed() < AWAY);
        state.revision += u64::from(state.people.len() != before);
        if known == Some(state.revision) {
            return None;
        }
        let people = state.people.iter().map(|((_, client), p)| {
            let (id, name) = p.user.clone().unzip();
            json!({"client": client, "id": id, "name": name, "path": p.path,
                "position": p.position, "version": p.version})
        });
        Some((state.revision, people.collect()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursors_move_with_edits_and_tabs_leave() {
        let presence = Presence::default();
        assert_eq!(presence.news(Some(0)), None);
        presence.place("a", Some((1, "Ada".into())), "main.tex", 4, 0);
        presence.place("b", None, "other.tex", 4, 0);
        presence.shift("main.tex", 1, |position| position + 2);
        let (revision, mut people) = presence.news(None).unwrap();
        people.sort_by_key(|person| person["client"].to_string());
        assert_eq!(people[0]["position"], 6);
        assert_eq!(
            (&people[0]["version"], &people[0]["name"]),
            (&json!(1), &json!("Ada"))
        );
        assert_eq!(
            (&people[1]["position"], &people[1]["id"]),
            (&json!(4), &Value::Null)
        );
        assert_eq!(presence.news(Some(revision)), None);
        // An edit to a file without cursors is no news.
        presence.shift("third.tex", 1, |position| position);
        assert_eq!(presence.news(Some(revision)), None);
        presence.forget(1);
        assert_eq!(presence.news(Some(revision)).unwrap().1.len(), 1);
        // Another account cannot end this tab's stay.
        presence.leave("b", Some(2));
        assert_eq!(presence.news(None).unwrap().1.len(), 1);
        presence.leave("b", None);
        assert!(presence.news(Some(revision)).unwrap().1.is_empty());
    }
}
