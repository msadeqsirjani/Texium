//! The text of one file while people edit it, with the updates that made it.
//! The server is the authority of `@codemirror/collab`: it accepts updates only
//! for its current version, and clients rebase theirs over what they missed.
use super::changes;
use serde_json::Value;
use std::{collections::VecDeque, sync::Arc};

/// Clients further behind than this load the text again.
const KEEP: usize = 1000;

#[derive(Debug)]
pub struct Update {
    pub changes: Value,
    pub client: String,
    pub review: Review,
}

#[derive(Debug, Default)]
pub enum Review {
    #[default]
    Editing,
    Suggesting {
        author: String,
        author_id: Option<i64>,
    },
    Resolve(String),
}

pub struct Document {
    /// Changes when the server starts the document again, so old clients reload.
    pub epoch: u64,
    text: String,
    /// The version of the oldest kept update.
    base: u64,
    updates: VecDeque<Arc<Update>>,
    /// The file used Windows line endings, which the editor never sees.
    pub crlf: bool,
    /// The revision of the file on disk when this document last read or wrote it.
    pub saved: String,
    /// People whose updates have not reached the disk yet: id and name.
    pub authors: Vec<(i64, String)>,
    pub dirty: bool,
    /// A write to disk is waiting to run.
    pub scheduled: bool,
    /// When someone last read or changed it.
    pub touched: std::time::Instant,
}

pub enum Pushed {
    Accepted(u64),
    /// The client missed updates. It pulls, rebases and pushes again.
    Behind,
}

impl Document {
    pub fn new(epoch: u64, disk: &str, saved: String) -> Self {
        Self {
            epoch,
            text: disk.replace("\r\n", "\n"),
            base: 0,
            updates: VecDeque::new(),
            crlf: disk.contains("\r\n"),
            saved,
            authors: Vec::new(),
            dirty: false,
            scheduled: false,
            touched: std::time::Instant::now(),
        }
    }

    pub fn version(&self) -> u64 {
        self.base + self.updates.len() as u64
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    /// The text as the file stores it.
    pub fn file_text(&self) -> String {
        if self.crlf {
            self.text.replace('\n', "\r\n")
        } else {
            self.text.clone()
        }
    }

    /// Apply updates made at `version`. Either all apply or none.
    pub fn push(
        &mut self,
        version: u64,
        updates: Vec<Update>,
        author: Option<(i64, String)>,
        before_commit: impl FnOnce(&str, &str, &[Update]) -> Result<(), super::Failure>,
    ) -> Result<Pushed, super::Failure> {
        if version != self.version() {
            return Ok(Pushed::Behind);
        }
        let mut text = self.text.clone();
        for update in &updates {
            text = changes::apply(&text, &update.changes).map_err(super::invalid)?;
        }
        if text.len() > super::super::LIMIT {
            return Err(super::invalid("The file would be larger than 2 MiB."));
        }
        before_commit(&self.text, &text, &updates)?;
        if text != self.text {
            self.dirty = true;
            if let Some(author) = author {
                if !self.authors.iter().any(|(id, _)| *id == author.0) {
                    self.authors.push(author);
                }
            }
        }
        self.text = text;
        self.updates.extend(updates.into_iter().map(Arc::new));
        while self.updates.len() > KEEP {
            self.updates.pop_front();
            self.base += 1;
        }
        Ok(Pushed::Accepted(self.version()))
    }

    /// Updates after `version`. None when the client must load the text again.
    pub fn since(&self, version: u64) -> Option<Vec<Arc<Update>>> {
        if version < self.base || version > self.version() {
            return None;
        }
        Some(
            self.updates
                .iter()
                .skip((version - self.base) as usize)
                .cloned()
                .collect(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn update(changes: Value) -> Update {
        Update {
            changes,
            client: "a".into(),
            review: Review::Editing,
        }
    }

    #[test]
    fn accepts_only_the_current_version() {
        let mut doc = Document::new(1, "one\r\ntwo", "r".into());
        assert_eq!(doc.text(), "one\ntwo");
        assert!(matches!(
            doc.push(
                0,
                vec![update(json!([7, [0, "!"]]))],
                Some((1, "Ada".into())),
                |_, _, _| Ok(())
            ),
            Ok(Pushed::Accepted(1))
        ));
        assert!(matches!(
            doc.push(
                0,
                vec![update(json!([8, [0, "?"]]))],
                None,
                |_, _, _| Ok(())
            ),
            Ok(Pushed::Behind)
        ));
        assert!(doc
            .push(1, vec![update(json!([99]))], None, |_, _, _| Ok(()))
            .is_err());
        assert_eq!(doc.version(), 1);
        assert_eq!(doc.file_text(), "one\r\ntwo!");
        assert_eq!(doc.since(0).unwrap().len(), 1);
        assert!(doc.since(2).is_none());
        assert!(doc.dirty && doc.authors == vec![(1, "Ada".into())]);
        assert!(doc
            .push(1, vec![update(json!([8, [0, "?"]]))], None, |_, _, _| {
                Err(super::super::invalid("Could not save review metadata."))
            })
            .is_err());
        assert_eq!(doc.version(), 1);
        assert_eq!(doc.text(), "one\ntwo!");
        for n in 0..KEEP as u64 + 5 {
            let length = changes::utf16_len(doc.text());
            doc.push(
                1 + n,
                vec![update(json!([length, [0, "x"]]))],
                None,
                |_, _, _| Ok(()),
            )
            .ok();
        }
        assert!(doc.since(0).is_none() && doc.since(doc.version() - 3).unwrap().len() == 3);
    }
}
