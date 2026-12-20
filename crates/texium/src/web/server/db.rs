//! The server database. Each migration runs once, in order, after a backup.
use rusqlite::Connection;
use std::{
    fs,
    io::{self, ErrorKind},
    path::Path,
    time::Duration,
};

const FILE: &str = "texium.db";

// Append new migrations. Never edit one that has been released.
const MIGRATIONS: &[&str] = &["
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT,
    is_admin INTEGER NOT NULL DEFAULT 0,
    suspended INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE one_time_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('setup', 'activate', 'reset')),
    expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    time INTEGER NOT NULL,
    user_id INTEGER,
    action TEXT NOT NULL
) STRICT;
"];

fn failure(error: rusqlite::Error) -> io::Error {
    io::Error::other(format!("Server database: {error}"))
}

// The database holds password hashes, so only its owner may read the folder.
#[cfg(unix)]
fn private(path: &Path, mode: u32) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(mode))
}
#[cfg(not(unix))]
fn private(_path: &Path, _mode: u32) -> io::Result<()> {
    Ok(())
}

/// Open the database of an existing server, or create one if `create` is set.
pub fn open(dir: &Path, create: bool) -> io::Result<Connection> {
    let path = dir.join(FILE);
    if !path.is_file() {
        if !create {
            return Err(io::Error::new(
                ErrorKind::NotFound,
                format!(
                    "{} has no Texium server. Run texium server start first.",
                    dir.display()
                ),
            ));
        }
        match fs::read_dir(dir) {
            Ok(mut entries) => {
                if entries.next().is_some() {
                    return Err(io::Error::other(format!(
                        "{} is not empty. Choose a new folder for the server data.",
                        dir.display()
                    )));
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => fs::create_dir_all(dir)?,
            Err(error) => return Err(error),
        }
        private(dir, 0o700)?;
        fs::File::create_new(&path)?;
        private(&path, 0o600)?;
    }
    let mut db = Connection::open(&path).map_err(failure)?;
    db.busy_timeout(Duration::from_secs(5)).map_err(failure)?;
    db.pragma_update(None, "journal_mode", "WAL")
        .map_err(failure)?;
    db.pragma_update(None, "foreign_keys", true)
        .map_err(failure)?;
    migrate(&mut db, Some(dir))?;
    Ok(db)
}

fn migrate(db: &mut Connection, backups: Option<&Path>) -> io::Result<()> {
    let version: u32 = db
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(failure)?;
    let version = version as usize;
    if version > MIGRATIONS.len() {
        return Err(io::Error::other(
            "This data was written by a newer Texium. Upgrade Texium to open it.",
        ));
    }
    if let (Some(dir), true) = (backups, version > 0 && version < MIGRATIONS.len()) {
        let copy = dir.join(format!("texium-v{version}.backup.db"));
        if !copy.exists() {
            db.execute("VACUUM INTO ?1", [copy.to_string_lossy()])
                .map_err(failure)?;
            private(&copy, 0o600)?;
        }
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(version) {
        let change = db.transaction().map_err(failure)?;
        change.execute_batch(sql).map_err(failure)?;
        change
            .pragma_update(None, "user_version", index as u32 + 1)
            .map_err(failure)?;
        change.commit().map_err(failure)?;
    }
    Ok(())
}

#[cfg(test)]
pub fn memory() -> Connection {
    let mut db = Connection::open_in_memory().unwrap();
    db.pragma_update(None, "foreign_keys", true).unwrap();
    migrate(&mut db, None).unwrap();
    db
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_private_data_and_refuses_foreign_folders() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("data");
        assert!(open(&dir, false).is_err());
        open(&dir, true).unwrap();
        // Opening again keeps the data and runs no migration twice.
        open(&dir, false).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&dir), 0o700);
            assert_eq!(mode(&dir.join(FILE)), 0o600);
        }
        let other = temp.path().join("paper");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("main.tex"), "").unwrap();
        assert!(open(&other, true).is_err());
    }

    #[test]
    fn refuses_data_from_a_newer_version() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("data");
        let db = open(&dir, true).unwrap();
        db.pragma_update(None, "user_version", 999).unwrap();
        drop(db);
        assert!(open(&dir, true).unwrap_err().to_string().contains("newer"));
    }
}
