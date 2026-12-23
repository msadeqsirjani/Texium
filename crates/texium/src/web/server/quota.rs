//! Storage per person, so one account cannot fill the machine. A project counts
//! against its owner. Build output is left out: Texium can make it again.
use super::super::{error, Failure};
use super::accounts::{get_meta, set_meta};
use axum::http::StatusCode;
use rusqlite::{params, Connection, OptionalExtension};
use std::{fs, path::Path};

/// One gibibyte per person unless an administrator chooses otherwise.
pub const DEFAULT_STORAGE: i64 = 1 << 30;
const STORAGE_KEY: &str = "storage limit";

/// The bytes of a project's files, its history and its comments.
pub fn measure(dir: &Path) -> u64 {
    fn walk(dir: &Path, top: bool) -> u64 {
        let Ok(entries) = fs::read_dir(dir) else {
            return 0;
        };
        entries
            .filter_map(Result::ok)
            .map(|entry| match entry.file_type() {
                Ok(kind) if kind.is_dir() => {
                    let path = entry.path();
                    if !top && path.ends_with(".texium/build") {
                        0
                    } else {
                        walk(&path, false)
                    }
                }
                Ok(kind) if kind.is_file() => entry.metadata().map_or(0, |meta| meta.len()),
                _ => 0,
            })
            .sum()
    }
    walk(dir, true)
}

/// Count the private Git object database alongside the editable files.
pub fn project_size(data: &Path, id: &str) -> u64 {
    measure(&data.join("projects").join(id)) + measure(&data.join("git").join(id))
}

pub fn check_import(db: &Connection, user: i64, size: u64) -> Result<(), Failure> {
    let usage = usage(db, user)?;
    if size > usage.limit.saturating_sub(usage.used).max(0) as u64 {
        return Err(full(true));
    }
    Ok(())
}

pub fn record_size(db: &Connection, project: &str, size: u64) -> Result<(), Failure> {
    db.execute(
        "UPDATE projects SET size = ?1 WHERE id = ?2",
        params![size as i64, project],
    )
    .map_err(error)?;
    Ok(())
}

pub fn default_limit(db: &Connection) -> Result<i64, Failure> {
    Ok(get_meta(db, STORAGE_KEY)?
        .and_then(|text| text.parse().ok())
        .unwrap_or(DEFAULT_STORAGE))
}

pub fn set_default_limit(db: &Connection, bytes: i64) -> Result<(), Failure> {
    set_meta(db, STORAGE_KEY, &check(bytes)?.to_string())
}

/// A person's own limit replaces the default. None returns them to it.
pub fn set_user_limit(db: &Connection, user: i64, bytes: Option<i64>) -> Result<(), Failure> {
    let bytes = bytes.map(check).transpose()?;
    db.execute(
        "UPDATE users SET storage_limit = ?1 WHERE id = ?2",
        params![bytes, user],
    )
    .map_err(error)?;
    Ok(())
}

fn check(bytes: i64) -> Result<i64, Failure> {
    if (1 << 20..=1 << 50).contains(&bytes) {
        Ok(bytes)
    } else {
        Err((
            StatusCode::BAD_REQUEST,
            "Choose a storage limit between 1 MB and 1 PB.".into(),
        ))
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Usage {
    pub used: i64,
    pub limit: i64,
    /// The person has their own limit instead of the default.
    pub custom: bool,
}

pub fn usage(db: &Connection, user: i64) -> Result<Usage, Failure> {
    let default = default_limit(db)?;
    db.query_row(
        "SELECT (SELECT COALESCE(SUM(size), 0) FROM projects WHERE owner_id = users.id), storage_limit
         FROM users WHERE id = ?1",
        [user],
        |row| {
            let own: Option<i64> = row.get(1)?;
            Ok(Usage {
                used: row.get(0)?,
                limit: own.unwrap_or(default),
                custom: own.is_some(),
            })
        },
    )
    .map_err(error)
}

fn full(owner: bool) -> Failure {
    let message = if owner {
        "You have used all of your storage. Delete files or projects, or ask an administrator for more space."
    } else {
        "The owner of this project has used all of their storage. Ask them to make room."
    };
    (StatusCode::INSUFFICIENT_STORAGE, message.into())
}

/// Refuse a new project when its owner-to-be has no room left.
pub fn room_for(db: &Connection, user: i64) -> Result<(), Failure> {
    let usage = usage(db, user)?;
    if usage.used >= usage.limit {
        return Err(full(true));
    }
    Ok(())
}

/// Refuse a change to a project whose owner has no room left. Deleting stays possible.
pub fn room_in(db: &Connection, project: &str, visitor: i64) -> Result<(), Failure> {
    let owner: Option<i64> = db
        .query_row(
            "SELECT owner_id FROM projects WHERE id = ?1",
            [project],
            |row| row.get(0),
        )
        .optional()
        .map_err(error)?;
    let Some(owner) = owner else { return Ok(()) };
    let usage = usage(db, owner)?;
    if usage.used >= usage.limit {
        return Err(full(owner == visitor));
    }
    Ok(())
}

/// Measure every project, for example after an upgrade or a restore.
pub fn refresh_all(data: &Path, db: &Connection) -> Result<(), Failure> {
    let ids: Vec<String> = db
        .prepare("SELECT id FROM projects")
        .map_err(error)?
        .query_map([], |row| row.get(0))
        .map_err(error)?
        .collect::<Result<_, _>>()
        .map_err(error)?;
    for id in ids {
        record_size(db, &id, project_size(data, &id))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{accounts, db::memory};
    use super::*;

    #[test]
    fn storage_counts_owned_projects_without_build_output() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join(".texium/build/pdflatex")).unwrap();
        fs::create_dir_all(dir.path().join(".texium/history")).unwrap();
        fs::write(dir.path().join("main.tex"), [0; 100]).unwrap();
        fs::write(dir.path().join(".texium/history/1.snapshot"), [0; 20]).unwrap();
        fs::write(
            dir.path().join(".texium/build/pdflatex/main.pdf"),
            [0; 5000],
        )
        .unwrap();
        assert_eq!(measure(dir.path()), 120);

        let db = memory();
        accounts::add_user(&db, "ada@x", "Ada", 1).unwrap();
        let ada = accounts::find(&db, "ada@x").unwrap().unwrap().0.id;
        db.execute(
            "INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p', 'P', ?1, 1)",
            [ada],
        )
        .unwrap();
        assert_eq!(
            usage(&db, ada).unwrap(),
            Usage {
                used: 0,
                limit: DEFAULT_STORAGE,
                custom: false
            }
        );
        set_default_limit(&db, 2 << 20).unwrap();
        record_size(&db, "p", 2 << 20).unwrap();
        assert!(room_in(&db, "p", ada).is_err() && room_for(&db, ada).is_err());
        set_user_limit(&db, ada, Some(3 << 20)).unwrap();
        assert!(room_in(&db, "p", ada).is_ok());
        assert!(usage(&db, ada).unwrap().custom);
        assert!(set_user_limit(&db, ada, Some(5)).is_err());
        set_user_limit(&db, ada, None).unwrap();
        assert_eq!(usage(&db, ada).unwrap().limit, 2 << 20);
    }
}
