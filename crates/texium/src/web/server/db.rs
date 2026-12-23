//! The server database. Each migration runs once, in order, after a backup.
use rusqlite::Connection;
use std::{
    fs,
    io::{self, ErrorKind},
    path::Path,
    time::Duration,
};

const FILE: &str = "texium.db";
const LOCK: &str = "server.lock";

// Append new migrations. Never edit one that has been released.
const MIGRATIONS: &[&str] = &[
    "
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
",
    "
CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX projects_owner ON projects(owner_id);
CREATE TABLE user_projects (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'active',
    starred INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    last_opened INTEGER,
    PRIMARY KEY (project_id, user_id)
) STRICT;
CREATE TABLE user_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT,
    tags TEXT,
    editor TEXT
) STRICT;
",
    "
ALTER TABLE projects ADD COLUMN link_sharing INTEGER NOT NULL DEFAULT 0;
CREATE TABLE members (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('viewer', 'reviewer', 'editor')),
    source TEXT NOT NULL CHECK (source IN ('invite', 'link')),
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, user_id)
) STRICT;
CREATE INDEX members_user ON members(user_id);
CREATE TABLE invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('viewer', 'reviewer', 'editor')),
    token_hash TEXT NOT NULL UNIQUE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    UNIQUE (project_id, email)
) STRICT;
CREATE INDEX invites_email ON invites(email);
-- Owners copy these links, so the tokens stay readable. Turning link sharing
-- off keeps them, as in Overleaf, and makes them stop working.
CREATE TABLE share_links (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
    token TEXT NOT NULL UNIQUE,
    PRIMARY KEY (project_id, role)
) STRICT;
",
    "
ALTER TABLE projects ADD COLUMN size INTEGER NOT NULL DEFAULT 0;
-- NULL uses the server's default limit.
ALTER TABLE users ADD COLUMN storage_limit INTEGER;
",
    "
-- People who sign up themselves have an address that nobody confirmed.
ALTER TABLE users ADD COLUMN email_confirmed INTEGER NOT NULL DEFAULT 1;
",
    "
-- SQLite cannot change a CHECK constraint, so the table is copied.
CREATE TABLE one_time_tokens_new (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('setup', 'activate', 'reset', 'confirm')),
    expires_at INTEGER NOT NULL
) STRICT;
INSERT INTO one_time_tokens_new SELECT token_hash, user_id, purpose, expires_at FROM one_time_tokens;
DROP TABLE one_time_tokens;
ALTER TABLE one_time_tokens_new RENAME TO one_time_tokens;
",
    "
-- A committed deletion may still have files left to remove after a crash.
CREATE TABLE deleted_projects (id TEXT PRIMARY KEY) STRICT;
",
];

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

/// Claim the data folder for one server. The lock lasts until the file closes.
pub fn lock(dir: &Path) -> io::Result<fs::File> {
    if !dir.join(FILE).is_file() {
        match fs::read_dir(dir) {
            Ok(entries) => {
                if entries.flatten().any(|entry| entry.file_name() != LOCK) {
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
    }
    let file = fs::File::create(dir.join(LOCK))?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(fs::TryLockError::WouldBlock) => Err(io::Error::other(format!(
            "Another Texium server already uses {}.",
            dir.display()
        ))),
        Err(fs::TryLockError::Error(error)) => Err(error),
    }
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
        let claimed = lock(&dir).unwrap();
        assert!(lock(&dir).unwrap_err().to_string().contains("already uses"));
        open(&dir, true).unwrap();
        drop(claimed);
        // Other tests spawn processes. A child shares the lock's file until it
        // calls exec, so the lock can stay held for a moment after the drop.
        let relocked = (0..100).find_map(|_| {
            lock(&dir).ok().or_else(|| {
                std::thread::sleep(std::time::Duration::from_millis(20));
                None
            })
        });
        assert!(relocked.is_some());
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
        assert!(lock(&other).is_err());
    }

    #[test]
    fn refuses_data_from_a_newer_version() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("data");
        let _claimed = lock(&dir).unwrap();
        let db = open(&dir, true).unwrap();
        db.pragma_update(None, "user_version", 999).unwrap();
        drop(db);
        assert!(open(&dir, true).unwrap_err().to_string().contains("newer"));
    }
}
