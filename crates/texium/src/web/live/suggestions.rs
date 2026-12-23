//! Derive tracked changes from the accepted text updates, including their
//! authenticated author. Stored offsets and CodeMirror positions use UTF-16.
use super::{
    changes,
    document::{Review, Update},
    invalid, Failure,
};
use serde_json::{json, Value};

fn id() -> Result<String, Failure> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(crate::web::error)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn position(item: &Value) -> usize {
    item["at"].as_u64().unwrap_or_default() as usize
}

fn units(item: &Value) -> usize {
    changes::utf16_len(item["text"].as_str().unwrap_or_default())
}

fn boundary(text: &[u16], at: usize) -> usize {
    let at = at.min(text.len());
    if text
        .get(at)
        .is_some_and(|unit| (0xdc00..=0xdfff).contains(unit))
    {
        at.saturating_sub(1)
    } else {
        at
    }
}

fn context(text: &[u16], at: usize) -> String {
    String::from_utf16_lossy(&text[boundary(text, at.saturating_sub(40))..at])
}

fn same_author(item: &Value, author: &str, author_id: Option<i64>) -> bool {
    match author_id {
        Some(id) => item["authorId"].as_i64() == Some(id),
        None => item["authorId"].is_null() && item["author"] == author,
    }
}

/// Older stored changes may have moved because a program edited the source on
/// disk. Locate their original text/context before mapping live changes.
pub(super) fn locate(list: Vec<Value>, source: &str) -> Vec<Value> {
    let text: Vec<_> = source.encode_utf16().collect();
    list.into_iter()
        .filter_map(|mut item| {
            let mut at = boundary(&text, position(&item));
            if item["kind"] == "insert" {
                let quote: Vec<_> = item["text"].as_str()?.encode_utf16().collect();
                if !text[at..].starts_with(&quote) {
                    at = text
                        .windows(quote.len())
                        .enumerate()
                        .filter(|(_, part)| *part == quote)
                        .min_by_key(|(pos, _)| pos.abs_diff(at))?
                        .0;
                }
            } else if let Some(before) = item["context"].as_str().filter(|s| !s.is_empty()) {
                let before: Vec<_> = before.encode_utf16().collect();
                if !text[..at].ends_with(&before) {
                    at = text
                        .windows(before.len())
                        .enumerate()
                        .filter(|(_, part)| *part == before)
                        .min_by_key(|(pos, _)| (pos + before.len()).abs_diff(at))?
                        .0
                        + before.len();
                }
            }
            item["at"] = at.into();
            if item["kind"] == "delete" {
                item["context"] = context(&text, at).into();
            }
            Some(item)
        })
        .collect()
}

#[derive(Debug)]
struct Span {
    from: usize,
    to: usize,
    at: usize,
    end: usize,
    kept: bool,
}

fn spans(value: &Value) -> Result<Vec<Span>, Failure> {
    let (mut old, mut new) = (0, 0);
    let mut result = Vec::new();
    for part in changes::parse(value).map_err(invalid)? {
        let (deleted, inserted, kept) = match part {
            changes::Part::Keep(n) => (n, n, true),
            changes::Part::Replace { delete, insert } => {
                (delete, changes::utf16_len(&insert), false)
            }
        };
        result.push(Span {
            from: old,
            to: old + deleted,
            at: new,
            end: new + inserted,
            kept,
        });
        old += deleted;
        new += inserted;
    }
    Ok(result)
}

/// Map a tracked insertion only over surviving characters. A direct edit
/// inside a suggestion must not assign the new characters to its author.
fn map_insert(item: &Value, spans: &[Span], text: &[u16]) -> Result<Vec<Value>, Failure> {
    let start = position(item);
    let end = start + units(item);
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for span in spans.iter().filter(|span| span.kept) {
        let from = start.max(span.from);
        let to = end.min(span.to);
        if from >= to {
            continue;
        }
        let a = span.at + from - span.from;
        let b = span.at + to - span.from;
        if let Some(last) = ranges.last_mut().filter(|last| last.1 == a) {
            last.1 = b;
        } else {
            ranges.push((a, b));
        }
    }
    ranges
        .into_iter()
        .enumerate()
        .map(|(index, (from, to))| {
            let mut next = item.clone();
            if index != 0 {
                next["id"] = id()?.into();
            }
            next["at"] = from.into();
            next["text"] = String::from_utf16(&text[from..to])
                .map_err(crate::web::error)?
                .into();
            Ok(next)
        })
        .collect()
}

fn new_item(
    path: &str,
    kind: &str,
    at: usize,
    text: String,
    author: &str,
    author_id: Option<i64>,
    time: u64,
) -> Result<Value, Failure> {
    let mut item = json!({"id":id()?, "path":path, "kind":kind,"at":at,"text":text,"author":author,"time":time});
    if let Some(author_id) = author_id {
        item["authorId"] = author_id.into();
    }
    Ok(item)
}

/// Exclude parts of the author's own pending insertions when recording a
/// deletion. Backspacing one's own suggestion simply shortens it.
fn deleted_text(
    text: &[u16],
    span: &Span,
    previous: &[Value],
    author: &str,
    author_id: Option<i64>,
) -> String {
    let mut inserts: Vec<_> = previous
        .iter()
        .filter(|item| item["kind"] == "insert" && same_author(item, author, author_id))
        .map(|item| (position(item), position(item) + units(item)))
        .collect();
    inserts.sort_unstable();
    let mut from = span.from;
    let mut deleted = Vec::new();
    for (start, end) in inserts {
        if end <= from || start >= span.to {
            continue;
        }
        if start > from {
            deleted.extend_from_slice(&text[from..start]);
        }
        from = from.max(end.min(span.to));
    }
    deleted.extend_from_slice(&text[from..span.to]);
    String::from_utf16_lossy(&deleted)
}

fn merge_inserts(mut list: Vec<Value>) -> Vec<Value> {
    list.sort_by_key(position);
    let mut result: Vec<Value> = Vec::with_capacity(list.len());
    let mut insertions: Vec<Value> = Vec::new();
    for item in list {
        if item["kind"] != "insert" {
            result.push(item);
            continue;
        }
        if let Some(last) = insertions.last_mut().filter(|last| {
            position(last) + units(last) == position(&item)
                && same_author(
                    last,
                    item["author"].as_str().unwrap_or_default(),
                    item["authorId"].as_i64(),
                )
        }) {
            last["text"] = format!(
                "{}{}",
                last["text"].as_str().unwrap_or_default(),
                item["text"].as_str().unwrap_or_default()
            )
            .into();
        } else {
            insertions.push(item);
        }
    }
    insertions.extend(result);
    insertions
}

fn one(
    path: &str,
    previous: Vec<Value>,
    old: &str,
    new: &str,
    update: &Update,
) -> Result<Vec<Value>, Failure> {
    let old: Vec<_> = old.encode_utf16().collect();
    let new: Vec<_> = new.encode_utf16().collect();
    let spans = spans(&update.changes)?;
    let mut list = Vec::new();
    for item in &previous {
        if matches!(&update.review, Review::Resolve(id) if item["id"] == *id) {
            continue;
        }
        if item["kind"] == "insert" {
            list.extend(map_insert(item, &spans, &new)?);
        } else {
            let mut item = item.clone();
            let at = changes::map_position(&update.changes, position(&item));
            item["at"] = at.into();
            item["context"] = context(&new, at).into();
            list.push(item);
        }
    }
    if let Review::Suggesting { author, author_id } = &update.review {
        let time = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        for span in spans.iter().filter(|span| !span.kept) {
            let deleted = deleted_text(&old, span, &previous, author, *author_id);
            if !deleted.is_empty() {
                let adjacent = previous
                    .iter()
                    .find(|item| {
                        item["kind"] == "delete"
                            && position(item) == span.to
                            && same_author(item, author, *author_id)
                    })
                    .or_else(|| {
                        previous.iter().find(|item| {
                            item["kind"] == "delete"
                                && position(item) == span.from
                                && same_author(item, author, *author_id)
                        })
                    });
                if let Some(adjacent) = adjacent {
                    if let Some(item) = list.iter_mut().find(|item| item["id"] == adjacent["id"]) {
                        let earlier = item["text"].as_str().unwrap_or_default();
                        item["text"] = if position(adjacent) == span.to {
                            format!("{deleted}{earlier}")
                        } else {
                            format!("{earlier}{deleted}")
                        }
                        .into();
                        item["at"] = span.at.into();
                        item["context"] = context(&new, span.at).into();
                        item["time"] = time.into();
                    }
                } else {
                    let mut item =
                        new_item(path, "delete", span.at, deleted, author, *author_id, time)?;
                    item["context"] = context(&new, span.at).into();
                    list.push(item);
                }
            }
            if span.end > span.at {
                let text =
                    String::from_utf16(&new[span.at..span.end]).map_err(crate::web::error)?;
                list.push(new_item(
                    path, "insert", span.at, text, author, *author_id, time,
                )?);
            }
        }
    }
    Ok(merge_inserts(list))
}

pub(super) fn remap(
    path: &str,
    list: Vec<Value>,
    before: &str,
    after: &str,
    updates: &[Update],
    restored: bool,
) -> Result<Vec<Value>, Failure> {
    if restored {
        return Ok(locate(list, after));
    }
    let mut list = locate(list, before);
    // Avoid processing the text twice for every ordinary update when nobody
    // has made suggestions in this file.
    if list.is_empty()
        && updates
            .iter()
            .all(|update| matches!(update.review, Review::Editing))
    {
        return Ok(list);
    }
    let mut text = before.to_owned();
    for update in updates {
        let next = changes::apply(&text, &update.changes).map_err(invalid)?;
        list = one(path, list, &text, &next, update)?;
        text = next;
    }
    Ok(list)
}

/// Construct the resolution on the server from the current suggestion, never
/// from text or ranges supplied by the caller.
pub(super) fn resolve(text: &str, item: &Value, accept: bool) -> Result<Value, Failure> {
    let length = changes::utf16_len(text);
    if accept {
        return Ok(json!([length]));
    }
    let at = position(item);
    let quote = item["text"]
        .as_str()
        .ok_or_else(|| invalid("Invalid suggestion."))?;
    let delete = if item["kind"] == "insert" {
        changes::utf16_len(quote)
    } else {
        0
    };
    if at + delete > length {
        return Err(invalid("The suggestion no longer matches the source."));
    }
    let mut part = vec![json!(delete)];
    if delete == 0 {
        part.extend(quote.split('\n').map(Value::from));
    }
    Ok(json!([at, part, length - at - delete]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn update(changes: Value, review: Review) -> Update {
        Update {
            changes,
            review,
            client: "test".into(),
        }
    }
    fn suggesting(id: i64) -> Review {
        Review::Suggesting {
            author: "Same name".into(),
            author_id: Some(id),
        }
    }

    #[test]
    fn mapped_suggestions_keep_their_authors_and_exclude_direct_insertions() {
        let list = remap(
            "main.tex",
            vec![],
            "😀word",
            "😀wordabc",
            &[update(json!([6, [0, "abc"]]), suggesting(1))],
            false,
        )
        .unwrap();
        let original = list[0]["id"].clone();
        let list = remap(
            "main.tex",
            list,
            "😀wordabc",
            "😀wordaXbc",
            &[update(json!([7, [0, "X"], 2]), Review::Editing)],
            false,
        )
        .unwrap();
        assert_eq!(
            list.iter()
                .map(|item| (item["at"].as_u64().unwrap(), item["text"].as_str().unwrap()))
                .collect::<Vec<_>>(),
            [(6, "a"), (8, "bc")]
        );
        assert_eq!(list[0]["id"], original);
        let list = remap(
            "main.tex",
            list,
            "😀wordaXbc",
            "😀wordaXYbc",
            &[update(json!([8, [0, "Y"], 2]), suggesting(2))],
            false,
        )
        .unwrap();
        assert_eq!(
            list.iter()
                .map(|item| (
                    item["text"].as_str().unwrap(),
                    item["authorId"].as_i64().unwrap()
                ))
                .collect::<Vec<_>>(),
            [("a", 1), ("Y", 2), ("bc", 1)]
        );
    }

    #[test]
    fn backspace_shortens_own_suggestion_and_rejection_restores_deleted_text() {
        let list = remap(
            "main.tex",
            vec![],
            "old",
            "new",
            &[update(json!([[3, "new"]]), suggesting(1))],
            false,
        )
        .unwrap();
        let list = remap(
            "main.tex",
            list,
            "new",
            "ne",
            &[update(json!([2, [1]]), suggesting(1))],
            false,
        )
        .unwrap();
        assert_eq!(list[0]["text"], "ne");
        assert_eq!(list[1]["text"], "old");
        let delete = list[1].clone();
        let changes = resolve("ne", &delete, false).unwrap();
        assert_eq!(changes::apply("ne", &changes).unwrap(), "oldne");
        let list = remap(
            "main.tex",
            list,
            "ne",
            "oldne",
            &[update(
                changes,
                Review::Resolve(delete["id"].as_str().unwrap().into()),
            )],
            false,
        )
        .unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["at"], 3);
        assert_eq!(list[0]["text"], "ne");
    }
}
