//! Comment ranges use the same UTF-16 positions as the live editor.
use super::{changes, document::Update};
use serde_json::Value;

fn line_offset(text: &[u16], line: usize, column: usize) -> usize {
    let mut start = 0;
    for (index, row) in text.split(|unit| *unit == b'\n' as u16).enumerate() {
        let end = start + row.len();
        if index + 1 >= line || end == text.len() {
            return start + column.min(row.len());
        }
        start = end + 1;
    }
    text.len()
}

fn locate(text: &[u16], thread: &Value) -> Option<(usize, usize)> {
    let line = thread["line"].as_u64()? as usize;
    let column = thread["column"].as_u64().unwrap_or(0) as usize;
    let quote: Vec<_> = thread["quote"].as_str()?.encode_utf16().collect();
    let start = line_offset(text, line, column);
    if quote.is_empty() || text[start..].starts_with(&quote) {
        return Some((start, start + quote.len()));
    }
    // Old threads only recorded a quote and an approximate line. Find the
    // nearest occurrence once, as the editor did before live anchors.
    let from = text
        .windows(quote.len())
        .enumerate()
        .filter(|(_, part)| *part == quote)
        .min_by_key(|(at, _)| (at.abs_diff(start), *at < start))?
        .0;
    Some((from, from + quote.len()))
}

fn place(thread: &mut Value, text: &[u16], from: usize, to: usize) -> bool {
    let quote = String::from_utf16(&text[from..to]).ok();
    let Some(quote) = quote.filter(|quote| quote.len() <= 4096) else {
        return false;
    };
    let prefix = &text[..from];
    let line = prefix.iter().filter(|unit| **unit == b'\n' as u16).count() + 1;
    let column = prefix
        .iter()
        .rposition(|unit| *unit == b'\n' as u16)
        .map_or(from, |end| from - end - 1);
    thread["line"] = line.into();
    thread["column"] = column.into();
    thread["quote"] = quote.into();
    true
}

/// Move existing threads through a batch of accepted live edits. A removed
/// selection stays in the overview; it must not attach to another copy of the
/// same words. A whole-file restore instead relocates the existing quote.
pub(super) fn remap(
    threads: &mut [Value],
    path: &str,
    before: &str,
    after: &str,
    updates: &[Update],
    restored: bool,
) {
    let before: Vec<_> = before.encode_utf16().collect();
    let after: Vec<_> = after.encode_utf16().collect();
    for thread in threads {
        if thread["path"] != path || thread["detached"] == true {
            continue;
        }
        let range = if restored {
            locate(&after, thread)
        } else {
            locate(&before, thread).and_then(|(mut from, mut to)| {
                for update in updates {
                    if from < to && !changes::retains_range(&update.changes, from, to) {
                        return None;
                    }
                    let point = from == to;
                    from = changes::map_position_with_assoc(&update.changes, from, true);
                    to = if point {
                        from
                    } else {
                        changes::map_position_with_assoc(&update.changes, to, false)
                    };
                    if !point && to <= from {
                        return None;
                    }
                }
                Some((from, to))
            })
        };
        if !range.is_some_and(|(from, to)| place(thread, &after, from, to)) {
            thread["detached"] = true.into();
        }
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
            review: Default::default(),
        }
    }

    #[test]
    fn ranges_follow_utf16_edits_and_do_not_jump_to_duplicates() {
        let mut threads = vec![json!({"path":"main.tex", "line":2, "column":0, "quote":"same"})];
        let before = "same\nsame";
        let after = "😀\nsame\nsame!";
        remap(
            &mut threads,
            "main.tex",
            before,
            after,
            &[update(json!([[0, "😀", ""], 9, [0, "!"]]))],
            false,
        );
        assert_eq!(threads[0]["line"], 3);
        assert_eq!(threads[0]["quote"], "same");
        remap(
            &mut threads,
            "main.tex",
            after,
            "😀\nsame\nsaXe!",
            &[update(json!([10, [1, "X"], 2]))],
            false,
        );
        assert_eq!(threads[0]["quote"], "saXe");
        remap(
            &mut threads,
            "main.tex",
            "😀\nsame\nsaXe!",
            "😀\nsame\n!",
            &[update(json!([8, [4], 1]))],
            false,
        );
        assert_eq!(threads[0]["detached"], true);
        assert_eq!(threads[0]["quote"], "saXe");
    }

    #[test]
    fn insertions_at_boundaries_are_outside_the_selection() {
        let mut threads = vec![
            json!({"path":"main.tex", "line":1, "column":2, "quote":"word"}),
            json!({"path":"main.tex", "line":1, "column":2, "quote":""}),
            json!({"path":"other.tex", "line":1, "column":2, "quote":"word"}),
        ];
        remap(
            &mut threads,
            "main.tex",
            "😀word",
            "😀(word)",
            &[update(json!([2, [0, "("], 4, [0, ")"]]))],
            false,
        );
        assert_eq!(threads[0]["column"], 3);
        assert_eq!(threads[0]["quote"], "word");
        assert_eq!(threads[1]["column"], 3);
        assert_eq!(threads[2]["column"], 2);
    }
}
