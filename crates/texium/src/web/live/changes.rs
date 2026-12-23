//! CodeMirror change sets, applied on the server. A change set is the JSON of
//! `ChangeSet.toJSON()`: a number keeps that many characters, and an array
//! `[deleted, ...lines]` replaces characters with lines joined by "\n".
//! Lengths count UTF-16 code units, as JavaScript strings do.
use serde_json::Value;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Part {
    Keep(usize),
    Replace { delete: usize, insert: String },
}

pub fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

pub(super) fn parse(value: &Value) -> Result<Vec<Part>, String> {
    let invalid = || "Invalid change set.".to_owned();
    let length = |value: &Value| {
        value
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .ok_or_else(invalid)
    };
    value
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .map(|part| match part {
            Value::Array(items) if !items.is_empty() => {
                let lines = items[1..]
                    .iter()
                    .map(|line| line.as_str().ok_or_else(invalid))
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(Part::Replace {
                    delete: length(&items[0])?,
                    insert: lines.join("\n"),
                })
            }
            _ => Ok(Part::Keep(length(part)?)),
        })
        .collect()
}

/// Apply a change set to `text`. The change set must cover the whole text.
pub fn apply(text: &str, changes: &Value) -> Result<String, String> {
    let parts = parse(changes)?;
    let mut out = String::with_capacity(text.len());
    let mut rest = text.chars();
    // Move `units` UTF-16 units of the text, keeping them or not.
    let mut take = |units: usize, keep: bool, out: &mut String| -> Result<(), String> {
        let mut left = units;
        while left > 0 {
            let c = rest
                .next()
                .ok_or("The change set is longer than the text.")?;
            let size = c.len_utf16();
            if size > left {
                return Err("The change set splits a character.".into());
            }
            left -= size;
            if keep {
                out.push(c);
            }
        }
        Ok(())
    };
    for part in parts {
        match part {
            Part::Keep(units) => take(units, true, &mut out)?,
            Part::Replace { delete, insert } => {
                take(delete, false, &mut out)?;
                out.push_str(&insert);
            }
        }
    }
    if rest.next().is_some() {
        return Err("The change set is shorter than the text.".into());
    }
    Ok(out)
}

/// Where a position of the old text is in the new one. Text inserted right at the
/// position goes after it, as with CodeMirror's `mapPos`.
pub fn map_position(changes: &Value, position: usize) -> usize {
    map_position_with_assoc(changes, position, false)
}

/// Map a range boundary with its CodeMirror association. A start follows an
/// insertion immediately before it; an end stays before an insertion after it.
pub(super) fn map_position_with_assoc(changes: &Value, position: usize, after: bool) -> usize {
    let (mut old, mut new) = (0, 0);
    for part in parse(changes).unwrap_or_default() {
        match part {
            Part::Keep(units) => {
                if position < old + units {
                    return new + (position - old);
                }
                old += units;
                new += units;
            }
            Part::Replace { delete, insert } => {
                if position < old + delete || (position == old && delete == 0 && !after) {
                    return if position == old || !after {
                        new
                    } else {
                        new + utf16_len(&insert)
                    };
                }
                old += delete;
                new += utf16_len(&insert);
            }
        }
    }
    new
}

/// Whether any of the original selected text survives this update.
pub(super) fn retains_range(changes: &Value, from: usize, to: usize) -> bool {
    let mut old = 0;
    for part in parse(changes).unwrap_or_default() {
        match part {
            Part::Keep(units) => {
                if old.max(from) < (old + units).min(to) {
                    return true;
                }
                old += units;
            }
            Part::Replace { delete, .. } => old += delete,
        }
    }
    false
}

/// A change set that replaces all of `old` with `new`, for changes made outside
/// the editor, such as restoring a version.
pub fn replace_all(old: &str, new: &str) -> Value {
    let mut part = vec![Value::from(utf16_len(old))];
    part.extend(new.split('\n').map(Value::from));
    Value::from(vec![Value::from(part)])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn applies_codemirror_change_sets() {
        assert_eq!(
            apply("hello", &json!([5, [0, " world"]])).unwrap(),
            "hello world"
        );
        assert_eq!(
            apply("a\nb", &json!([[1, "x", "y"], 2])).unwrap(),
            "x\ny\nb"
        );
        assert_eq!(apply("abc", &json!([1, [1], 1])).unwrap(), "ac");
        // An emoji is two UTF-16 units.
        assert_eq!(apply("😀x", &json!([2, [1, "y"]])).unwrap(), "😀y");
        assert!(apply("😀x", &json!([1, [2]])).is_err());
        assert!(apply("abc", &json!([2])).is_err());
        assert!(apply("abc", &json!([4])).is_err());
        assert!(apply("abc", &json!({"a": 1})).is_err());
        assert!(apply("abc", &json!([[1, 2]])).is_err());
        // Positions before, at, inside and after changes.
        let changes = json!([2, [0, "é😀"], 2, [3, "x"], 1]);
        let mapped: Vec<_> = (0..=8).map(|p| map_position(&changes, p)).collect();
        assert_eq!(mapped, [0, 1, 2, 6, 7, 7, 7, 8, 9]);
        let all = replace_all("old\ntext", "new\nwords");
        assert_eq!(apply("old\ntext", &all).unwrap(), "new\nwords");
    }
}
