//! Project review threads are independent of TeX sources and normal ZIP exports.
use super::revision;
use super::{error, policy::Role, read_source, Author, Failure, Session, Signed, LIMIT};
use axum::{
    extract::RawQuery,
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Extension,
};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::{fs, io::Write, path::Path, sync::Arc};

pub(super) const ENTRY: &str = "texium-comments.json";

fn invalid() -> Failure {
    (StatusCode::BAD_REQUEST, "Invalid project comments.".into())
}

pub(super) fn validate(data: &[u8]) -> Result<(), Failure> {
    let threads: serde_json::Value = serde_json::from_slice(data).map_err(|_| invalid())?;
    let text = |value: &serde_json::Value, max: usize| {
        value
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.len() <= max)
    };
    for thread in threads.as_array().ok_or_else(invalid)? {
        let messages = thread["messages"].as_array().ok_or_else(invalid)?;
        if !text(&thread["path"], 4096)
            || !thread["line"]
                .as_u64()
                .is_some_and(|n| n > 0 && n <= LIMIT as u64 + 1)
            || thread
                .get("column")
                .is_some_and(|n| n.as_u64().is_none_or(|v| v > LIMIT as u64))
            || !thread["quote"].as_str().is_some_and(|s| s.len() <= 4096)
            || thread.get("detached").is_some_and(|v| !v.is_boolean())
            || !thread["resolved"].is_boolean()
            || messages.is_empty()
            || messages.iter().any(|m| {
                !text(&m["author"], 512)
                    || !text(&m["text"], 16000)
                    || !m["time"].as_u64().is_some_and(|t| t < 8640000000000000)
                    || m.get("authorId").is_some_and(|id| !id.is_i64())
            })
        {
            return Err(invalid());
        }
    }
    Ok(())
}

pub(super) fn read(root: &Path) -> Result<String, Failure> {
    match read_source(root.join(".texium/comments.json")) {
        Ok(body) => {
            validate(body.as_bytes())?;
            Ok(body)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("[]".into()),
        Err(e) => Err(error(e)),
    }
}
pub(super) async fn list(
    Extension(session): Extension<Arc<Session>>,
) -> Result<impl IntoResponse, Failure> {
    let body = read(&session.root)?;
    Ok(([(header::ETAG, revision(&body))], body))
}

pub(super) fn write(root: &Path, body: &str) -> Result<(), Failure> {
    let dir = root.join(".texium");
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        fs::create_dir(&dir).map_err(error)?;
    }
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(error)?;
    file.write_all(body.as_bytes()).map_err(error)?;
    file.persist(dir.join("comments.json")).map_err(error)?;
    Ok(())
}

/// Prepare mapped anchors for an accepted live edit. The caller holds the
/// review writer until both text-related metadata files have been published.
pub(super) fn remap(
    session: &Session,
    map: impl FnOnce(&mut [Value]),
) -> Result<Option<String>, Failure> {
    let body = read(&session.root)?;
    let mut threads: Vec<Value> = serde_json::from_str(&body).map_err(|_| invalid())?;
    if threads.is_empty() {
        return Ok(None);
    }
    let original = threads.clone();
    map(&mut threads);
    if threads == original {
        return Ok(None);
    }
    let body = serde_json::to_string(&threads).map_err(error)?;
    if body.len() > LIMIT {
        return Err(invalid());
    }
    validate(body.as_bytes())?;
    Ok(Some(body))
}
// A message is known by the time of its thread's first message and its own time.
fn messages(threads: &Value) -> HashMap<(u64, u64), &Map<String, Value>> {
    let mut found = HashMap::new();
    for thread in threads.as_array().into_iter().flatten() {
        let list = thread["messages"].as_array().into_iter().flatten();
        let first = thread["messages"][0]["time"].as_u64().unwrap_or_default();
        for message in list.filter_map(Value::as_object) {
            found.insert(
                (first, message["time"].as_u64().unwrap_or_default()),
                message,
            );
        }
    }
    found
}

/// On a server, new messages carry the signed-in person. Only authors change or
/// delete their messages, and the owner may delete any. Messages from before
/// accounts have no author id, so only the owner deletes those.
pub(super) fn stamp(old: &str, new: &str, author: &Author) -> Result<String, Failure> {
    let refused = || {
        (
            StatusCode::FORBIDDEN,
            "You can only change or delete your own comments.".to_owned(),
        )
    };
    let old: Value = serde_json::from_str(old).map_err(|_| invalid())?;
    let mut new: Value = serde_json::from_str(new).map_err(|_| invalid())?;
    let before = messages(&old);
    let own = |message: &Map<String, Value>| {
        message.get("authorId").and_then(Value::as_i64) == Some(author.id)
    };
    let mut kept = std::collections::HashSet::new();
    for thread in new.as_array_mut().ok_or_else(invalid)? {
        let first = thread["messages"][0]["time"].as_u64().unwrap_or_default();
        // The server owns the position of existing threads. Replies and message
        // edits must not overwrite an anchor that moved with the source.
        if let Some(previous) = old
            .as_array()
            .into_iter()
            .flatten()
            .find(|candidate| candidate["messages"][0]["time"].as_u64() == Some(first))
        {
            let thread = thread.as_object_mut().ok_or_else(invalid)?;
            for field in ["path", "line", "column", "quote", "detached"] {
                if let Some(value) = previous.get(field) {
                    thread.insert(field.into(), value.clone());
                } else {
                    thread.remove(field);
                }
            }
        }
        for message in thread["messages"].as_array_mut().ok_or_else(invalid)? {
            let key = (first, message["time"].as_u64().unwrap_or_default());
            let message = message.as_object_mut().ok_or_else(invalid)?;
            match before.get(&key) {
                Some(previous) => {
                    if previous.get("text") != message.get("text") && !own(previous) {
                        return Err(refused());
                    }
                    for field in ["author", "authorId"] {
                        match previous.get(field) {
                            Some(value) => message.insert(field.into(), value.clone()),
                            None => message.remove(field),
                        };
                    }
                }
                None => {
                    message.insert("author".into(), author.name.clone().into());
                    message.insert("authorId".into(), author.id.into());
                }
            }
            kept.insert(key);
        }
    }
    let removed = before.iter().filter(|(key, _)| !kept.contains(key));
    for (_, message) in removed {
        if !own(message) && author.role != Role::Owner {
            return Err(refused());
        }
    }
    Ok(new.to_string())
}

pub(super) async fn save(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    RawQuery(raw): RawQuery,
    headers: HeaderMap,
    body: String,
) -> Result<impl IntoResponse, Failure> {
    validate(body.as_bytes())?;
    super::live::with_review_version(&session, raw.as_deref(), || {
        let _lock = session
            .comment_writer
            .try_lock()
            .map_err(|_| (StatusCode::CONFLICT, "Project busy. Try again.".into()))?;
        let current = read(&session.root)?;
        if headers.get(header::IF_MATCH).and_then(|v| v.to_str().ok()) != Some(&revision(&current))
        {
            return Err((
                StatusCode::PRECONDITION_FAILED,
                "Comments changed. Reopen Comments before saving.".into(),
            ));
        }
        let body = match signed {
            Some(Extension(author)) => stamp(&current, &body, &author)?,
            None => body,
        };
        write(&session.root, &body)?;
        session
            .events
            .emit(serde_json::json!({"type": "comments"}), Some(&headers));
        Ok(([(header::ETAG, revision(&body))], body))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn person(id: i64, role: Role) -> Author {
        Author {
            id,
            name: format!("P{id}"),
            role,
        }
    }
    fn thread(messages: Value) -> String {
        json!([{"path": "main.tex", "line": 1, "quote": "", "resolved": false, "messages": messages}]).to_string()
    }

    #[test]
    fn messages_keep_their_authors() {
        let (ada, bo) = (person(1, Role::Owner), person(2, Role::Reviewer));
        let posted = stamp(
            "[]",
            &thread(json!([{"author": "Mallory", "text": "Hi", "time": 1}])),
            &bo,
        )
        .unwrap();
        assert!(posted.contains(r#""author":"P2","authorId":2"#), "{posted}");
        let replied: Value = serde_json::from_str(&posted).unwrap();
        let mut list = replied[0]["messages"].as_array().unwrap().clone();
        list.push(json!({"author": "x", "text": "Reply", "time": 2}));
        let replied = stamp(&posted, &thread(Value::from(list.clone())), &ada).unwrap();
        // Ada cannot reword Bo's message, and Bo cannot delete Ada's reply.
        list[0]["text"] = "Changed".into();
        assert!(stamp(&replied, &thread(Value::from(list.clone())), &ada).is_err());
        list.truncate(1);
        list[0]["text"] = "Hi".into();
        assert!(stamp(&replied, &thread(Value::from(list.clone())), &bo).is_err());
        // Bo rewords his own message. The owner deletes the thread.
        let mut own: Value = serde_json::from_str(&replied).unwrap();
        own[0]["messages"][0]["text"] = "Hello".into();
        own[0]["messages"][0]["authorId"] = 1.into();
        let saved = stamp(&replied, &own.to_string(), &bo).unwrap();
        let first = &serde_json::from_str::<Value>(&saved).unwrap()[0]["messages"][0];
        assert_eq!(
            (&first["text"], &first["authorId"]),
            (&json!("Hello"), &json!(2))
        );
        assert!(stamp(&saved, "[]", &bo).is_err());
        assert_eq!(stamp(&saved, "[]", &ada).unwrap(), "[]");
    }
}
