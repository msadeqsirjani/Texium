//! Review metadata is written immediately, while source edits are flushed after
//! a short delay. Keep a per-file checkpoint of the last on-disk review state
//! until that delayed write succeeds. This prevents a killed process from
//! leaving ranges or pending suggestions referring to text that never saved.
use super::{anchors, suggestions};
use crate::web::{changes, comments, error, read_source, revision, Failure, LIMIT};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

fn directory(root: &Path) -> PathBuf {
    root.join(".texium/live-review")
}

fn checkpoint(root: &Path, path: &str) -> PathBuf {
    directory(root).join(format!("{}.json", revision(path).trim_matches('"')))
}

fn real_dir(path: &Path) -> Result<(), Failure> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(error("Invalid live review directory.")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => fs::create_dir(path).map_err(error),
        Err(e) => Err(error(e)),
    }
}

fn read(root: &Path, path: &str) -> Result<Option<Value>, Failure> {
    let file = checkpoint(root, path);
    let meta = match fs::symlink_metadata(&file) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    if !meta.is_file()
        || meta.len() > (2 * LIMIT + 4096) as u64
        || !fs::symlink_metadata(directory(root)).is_ok_and(|m| m.is_dir())
        || !fs::symlink_metadata(root.join(".texium")).is_ok_and(|m| m.is_dir())
    {
        return Err(error("Invalid live review checkpoint."));
    }
    let value: Value = serde_json::from_slice(&fs::read(file).map_err(error)?).map_err(error)?;
    if value["path"] != path
        || value["saved"].as_str().is_none()
        || value["expected"].as_str().is_none()
        || !value["comments"].is_array()
        || !value["suggestions"].is_array()
    {
        return Err(error("Invalid live review checkpoint."));
    }
    comments::validate(value["comments"].to_string().as_bytes())?;
    changes::validate(value["suggestions"].to_string().as_bytes())?;
    if value["comments"]
        .as_array()
        .unwrap()
        .iter()
        .chain(value["suggestions"].as_array().unwrap())
        .any(|item| item["path"] != path)
    {
        return Err(error("Invalid live review checkpoint."));
    }
    Ok(Some(value))
}

/// Called with the document and review writer locked. Preserve the baseline
/// across all edits until the file is written. An expected revision tells a
/// restart whether a source write completed just before the process stopped.
pub(super) fn record(
    root: &Path,
    path: &str,
    saved: &str,
    expected: &str,
    needed: bool,
) -> Result<(), Failure> {
    let existing = read(root, path)?;
    if existing.is_none() && !needed {
        return Ok(());
    }
    let mut value = if let Some(existing) = existing.filter(|v| v["saved"] == saved) {
        existing
    } else {
        let threads: Vec<Value> = serde_json::from_str(&comments::read(root)?).map_err(error)?;
        let threads: Vec<_> = threads
            .into_iter()
            .filter(|thread| thread["path"] == path)
            .collect();
        json!({"path":path,"saved":saved,"comments":threads,"suggestions":changes::for_file(root,path)?})
    };
    if value["expected"] == expected {
        return Ok(());
    }
    value["expected"] = expected.into();
    real_dir(&root.join(".texium"))?;
    let dir = directory(root);
    real_dir(&dir)?;
    let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(error)?;
    serde_json::to_writer(&mut temp, &value).map_err(error)?;
    temp.flush().map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    temp.persist(checkpoint(root, path)).map_err(error)?;
    Ok(())
}

pub(super) fn clear(root: &Path, path: &str) -> Result<(), Failure> {
    if read(root, path)?.is_none() {
        return Ok(());
    }
    match fs::remove_file(checkpoint(root, path)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(error(e)),
    }
}

/// Restore only anchor fields and suggestions for this file. Replies,
/// resolutions and deletions of comment threads are independent of the source
/// write, so preserve their current state. New comments on unsaved text stay
/// accessible in the overview with detached anchors.
pub(in crate::web) fn recover(root: &Path, path: &str) -> Result<bool, Failure> {
    let Some(value) = read(root, path)? else {
        return Ok(false);
    };
    let source = read_source(root.join(path)).map_err(error)?;
    let actual = revision(&source);
    if value["expected"] == actual {
        clear(root, path)?;
        return Ok(false);
    }
    let source = source.replace("\r\n", "\n");
    let mut threads: Vec<Value> = serde_json::from_str(&comments::read(root)?).map_err(error)?;
    let baseline = value["comments"]
        .as_array()
        .ok_or_else(|| error("Invalid live review checkpoint."))?;
    for thread in threads.iter_mut().filter(|thread| thread["path"] == path) {
        let first = thread["messages"][0]["time"].clone();
        if let Some(previous) = baseline
            .iter()
            .find(|item| item["messages"][0]["time"] == first)
        {
            let current = thread
                .as_object_mut()
                .ok_or_else(|| error("Invalid comment thread."))?;
            for field in ["line", "column", "quote", "detached"] {
                if let Some(value) = previous.get(field) {
                    current.insert(field.into(), value.clone());
                } else {
                    current.remove(field);
                }
            }
        } else {
            thread["detached"] = true.into();
        }
    }
    // An external edit still wins. Relocate the baseline anchors against that
    // file, using the same rules as restoring a whole source version.
    if value["saved"] != actual {
        anchors::remap(&mut threads, path, &source, &source, &[], true);
    }
    let mut list: Vec<Value> = serde_json::from_str(&changes::read(root)?).map_err(error)?;
    list.retain(|item| item["path"] != path);
    let baseline = value["suggestions"]
        .as_array()
        .ok_or_else(|| error("Invalid live review checkpoint."))?
        .clone();
    list.extend(suggestions::locate(baseline, &source));
    let comments = serde_json::to_string(&threads).map_err(error)?;
    let tracked = serde_json::to_string(&list).map_err(error)?;
    if comments.len() > LIMIT || tracked.len() > LIMIT {
        return Err(error("Recovered review metadata is too large."));
    }
    // Idempotent: leave the checkpoint in place if either write fails.
    comments::write(root, &comments)?;
    changes::write(root, &tracked)?;
    clear(root, path)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thread(path: &str, line: usize, time: u64) -> Value {
        json!({"path":path,"line":line,"column":0,"quote":"same","resolved":false,
            "messages":[{"author":"Ada","text":"Discuss","time":time}]})
    }
    fn insertion(path: &str, at: usize, text: &str) -> Value {
        json!({"path":path,"id":path,"at":at,"text":text,"kind":"insert","author":"Ada","time":1})
    }

    #[test]
    fn restores_only_the_unsaved_file_review_state() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let root = root.as_path();
        fs::write(root.join("main.tex"), "same\nsame").unwrap();
        comments::write(
            root,
            &json!([thread("main.tex", 2, 1), thread("other.tex", 1, 2)]).to_string(),
        )
        .unwrap();
        changes::write(
            root,
            &json!([
                insertion("main.tex", 5, "same"),
                insertion("other.tex", 0, "x")
            ])
            .to_string(),
        )
        .unwrap();
        record(
            root,
            "main.tex",
            &revision("same\nsame"),
            &revision("prefix\nsame\nsame"),
            true,
        )
        .unwrap();
        let mut moved = thread("main.tex", 3, 1);
        moved["resolved"] = true.into();
        moved["messages"][0]["text"] = "Updated discussion".into();
        comments::write(
            root,
            &json!([moved, thread("other.tex", 4, 2), thread("main.tex", 1, 3)]).to_string(),
        )
        .unwrap();
        changes::write(
            root,
            &json!([
                insertion("main.tex", 12, "same"),
                insertion("other.tex", 4, "y")
            ])
            .to_string(),
        )
        .unwrap();
        assert!(recover(root, "main.tex").unwrap());
        let threads: Value = serde_json::from_str(&comments::read(root).unwrap()).unwrap();
        assert_eq!(threads[0]["line"], 2);
        assert_eq!(threads[0]["resolved"], true);
        assert_eq!(threads[0]["messages"][0]["text"], "Updated discussion");
        assert_eq!(threads[1]["line"], 4);
        assert_eq!(threads[2]["detached"], true);
        let tracked: Value = serde_json::from_str(&changes::read(root).unwrap()).unwrap();
        assert_eq!(tracked[0]["text"], "y");
        assert_eq!(tracked[1]["at"], 5);
        assert!(!recover(root, "main.tex").unwrap());
    }

    #[test]
    fn completed_source_write_preserves_latest_review_state() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let root = root.as_path();
        fs::write(root.join("main.tex"), "same").unwrap();
        comments::write(root, &json!([thread("main.tex", 1, 1)]).to_string()).unwrap();
        record(
            root,
            "main.tex",
            &revision("same"),
            &revision("prefix\nsame"),
            true,
        )
        .unwrap();
        comments::write(root, &json!([thread("main.tex", 2, 1)]).to_string()).unwrap();
        fs::write(root.join("main.tex"), "prefix\nsame").unwrap();
        assert!(!recover(root, "main.tex").unwrap());
        let threads: Value = serde_json::from_str(&comments::read(root).unwrap()).unwrap();
        assert_eq!(threads[0]["line"], 2);
        assert!(read(root, "main.tex").unwrap().is_none());
    }
}
