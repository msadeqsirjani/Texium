//! Projects of the server: who owns them, how each person files them, and where
//! their documents live. Documents stay plain files under DATA/projects/ID.
use super::super::{
    error, files,
    policy::Role,
    projects::{self, FOLDER},
    Failure, DEFAULT_SOURCE,
};
use super::accounts::User;
use axum::http::StatusCode;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

// These settings change the PDF, so everyone who works on a project shares them.
// All other editor settings belong to the person.
const PROJECT_SETTINGS: [&str; 4] = ["mainFile", "engine", "compileMode", "stopOnError"];

pub struct Listed {
    pub id: String,
    pub name: String,
    pub opened: i64,
    pub meta: Value,
    pub role: Role,
}

// A member who joined through a link keeps access only while link sharing is on.
const VISIBLE: &str =
    "(p.owner_id = ?1 OR (m.role IS NOT NULL AND (m.source = 'invite' OR p.link_sharing = 1)))";

fn role(owner: bool, member: Option<String>, source: Option<String>) -> Role {
    match (owner, member.as_deref().and_then(Role::member)) {
        (true, _) => Role::Owner,
        (false, Some(Role::Viewer)) if source.as_deref() == Some("link") => Role::Restricted,
        (false, Some(role)) => role,
        (false, None) => Role::Restricted,
    }
}

pub fn new_id() -> Result<String, Failure> {
    let mut bytes = [0u8; 12];
    getrandom::fill(&mut bytes).map_err(error)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// The name of a project and the role of a user in it. None hides the project.
pub fn access(db: &Connection, id: &str, user: i64) -> Result<Option<(String, Role)>, Failure> {
    db.query_row(
        &format!(
            "SELECT p.name, p.owner_id = ?1 AS owns, m.role, m.source FROM projects p
             LEFT JOIN members m ON m.project_id = p.id AND m.user_id = ?1
             WHERE p.id = ?2 AND {VISIBLE}"
        ),
        params![user, id],
        |row| Ok((row.get(0)?, role(row.get(1)?, row.get(2)?, row.get(3)?))),
    )
    .optional()
    .map_err(error)
}

pub fn list(db: &Connection, user: i64) -> Result<Vec<Listed>, Failure> {
    let mut query = db
        .prepare(&format!(
            "SELECT p.id, p.name, p.created_at, u.status, u.starred, u.tags, u.last_opened,
                    p.owner_id = ?1 AS owns, m.role, m.source, o.name AS owner
                 FROM projects p
                 JOIN users o ON o.id = p.owner_id
                 LEFT JOIN members m ON m.project_id = p.id AND m.user_id = ?1
                 LEFT JOIN user_projects u ON u.project_id = p.id AND u.user_id = ?1
                 WHERE {VISIBLE}"
        ))
        .map_err(error)?;
    let rows = query
        .query_map([user], |row| {
            let tags: Option<String> = row.get("tags")?;
            let tags: Value = tags
                .and_then(|text| serde_json::from_str(&text).ok())
                .unwrap_or_else(|| json!([]));
            let status: Option<String> = row.get("status")?;
            let starred: Option<bool> = row.get("starred")?;
            let opened: Option<i64> = row.get("last_opened")?;
            let role = role(row.get("owns")?, row.get("role")?, row.get("source")?);
            let mut meta = json!({
                "status": status.as_deref().unwrap_or("active"),
                "starred": starred.unwrap_or_default(),
                "tags": tags,
            });
            if role != Role::Owner {
                meta["sharedBy"] = row.get::<_, String>("owner")?.into();
            }
            Ok(Listed {
                role,
                id: row.get("id")?,
                name: row.get("name")?,
                opened: opened.unwrap_or(row.get("created_at")?),
                meta,
            })
        })
        .map_err(error)?;
    rows.collect::<Result<_, _>>().map_err(error)
}

pub fn mark_opened(db: &Connection, id: &str, user: i64, now: i64) -> Result<(), Failure> {
    db.execute(
        "INSERT INTO user_projects (project_id, user_id, last_opened) VALUES (?1, ?2, ?3)
         ON CONFLICT (project_id, user_id) DO UPDATE SET last_opened = ?3",
        params![id, user, now],
    )
    .map_err(error)?;
    Ok(())
}

/// Save how one person files a project. `meta` comes from `projects::metadata`.
pub fn file_under(db: &Connection, id: &str, user: i64, meta: &Value) -> Result<(), Failure> {
    db.execute(
        "INSERT INTO user_projects (project_id, user_id, status, starred, tags) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (project_id, user_id) DO UPDATE SET status = ?3, starred = ?4, tags = ?5",
        params![
            id,
            user,
            meta["status"].as_str(),
            meta["starred"].as_bool(),
            meta["tags"].to_string()
        ],
    )
    .map_err(error)?;
    Ok(())
}

pub fn rename(db: &Connection, id: &str, name: &str) -> Result<(), Failure> {
    db.execute("UPDATE projects SET name = ?1 WHERE id = ?2", [name, id])
        .map_err(error)?;
    Ok(())
}

/// Permanent deletion is reserved for the owner after moving their project to Trash.
pub fn check_delete(db: &Connection, id: &str, user: i64) -> Result<(), Failure> {
    let (_, role) =
        access(db, id, user)?.ok_or((StatusCode::NOT_FOUND, "Project unavailable.".into()))?;
    if role != Role::Owner {
        return Err((
            StatusCode::FORBIDDEN,
            "Only the owner can permanently delete a project.".into(),
        ));
    }
    let trashed: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM user_projects WHERE project_id = ?1 AND user_id = ?2 AND status = 'trash')", params![id, user], |row| row.get(0)).map_err(error)?;
    if !trashed {
        return Err((
            StatusCode::CONFLICT,
            "Move the project to Trash before deleting it permanently.".into(),
        ));
    }
    Ok(())
}

/// Make a deletion visible atomically, including every member, invite and share
/// link. Keep a cleanup record in the same transaction as the project removal.
pub fn delete_project(db: &mut Connection, id: &str, user: i64, now: i64) -> Result<(), Failure> {
    let transaction = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(error)?;
    check_delete(&transaction, id, user)?;
    transaction
        .execute("INSERT INTO deleted_projects (id) VALUES (?1)", [id])
        .map_err(error)?;
    transaction
        .execute("DELETE FROM projects WHERE id = ?1", [id])
        .map_err(error)?;
    super::accounts::record(
        &transaction,
        Some(user),
        &format!("delete project {id}"),
        now,
    )?;
    transaction.commit().map_err(error)
}

/// Only server-generated identifiers may be used for filesystem cleanup.
/// A retry is safe when either directory has already been removed.
pub fn remove_deleted_files(data: &Path, id: &str) -> io::Result<()> {
    if id.len() != 24 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid deleted project identifier",
        ));
    }
    for folder in ["projects", "git"] {
        let parent = data.join(folder);
        match fs::symlink_metadata(&parent) {
            Ok(meta) if meta.is_dir() => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Ok(_) => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Project storage is not a regular directory",
                ))
            }
            Err(e) => return Err(e),
        }
        let path = parent.join(id);
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_dir() => fs::remove_dir_all(path)?,
            Ok(_) => fs::remove_file(path)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

pub fn finish_delete(db: &Connection, id: &str) -> Result<(), Failure> {
    db.execute("DELETE FROM deleted_projects WHERE id = ?1", [id])
        .map_err(error)?;
    Ok(())
}

/// Resume deletions whose database transaction committed before a server stop.
pub fn resume_deletions(data: &Path, db: &Connection) -> Result<(), Failure> {
    let ids: Vec<String> = db
        .prepare("SELECT id FROM deleted_projects WHERE NOT EXISTS (SELECT 1 FROM projects WHERE projects.id = deleted_projects.id)")
        .map_err(error)?
        .query_map([], |row| row.get(0))
        .map_err(error)?
        .collect::<Result<_, _>>()
        .map_err(error)?;
    for id in ids {
        match remove_deleted_files(data, &id) {
            Ok(()) => finish_delete(db, &id)?,
            Err(e) => eprintln!("Could not finish deleting project {id}: {e}"),
        }
    }
    Ok(())
}

pub fn check_name(name: &str) -> Result<(), Failure> {
    files::validate_name(name)?;
    if name.contains('/') || name.len() > 160 {
        return Err(projects::bad("Use a project name of up to 160 bytes."));
    }
    Ok(())
}

/// Create a project. `fill` writes its files before anyone can see it.
pub fn create<'a>(
    data: &Path,
    db: &dyn Fn() -> Result<DbGuard<'a>, Failure>,
    owner: i64,
    name: &str,
    now: i64,
    fill: impl FnOnce(&Path, &str) -> Result<(), Failure>,
) -> Result<String, Failure> {
    let folder = data.join("projects");
    fs::create_dir_all(&folder).map_err(error)?;
    let stage = tempfile::Builder::new()
        .prefix(".new-")
        .tempdir_in(&folder)
        .map_err(error)?;
    let id = new_id()?;
    let target = folder.join(&id);
    let git = data.join("git").join(&id);
    if let Err(failure) =
        fill(stage.path(), &id).and_then(|()| fs::rename(stage.path(), &target).map_err(error))
    {
        let _ = fs::remove_dir_all(&git);
        return Err(failure);
    }
    let saved = db().and_then(|db| {
        db.execute(
            "INSERT INTO projects (id, name, owner_id, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![id, name, owner, now],
        )
        .map_err(error)
    });
    if let Err(failure) = saved {
        let _ = fs::remove_dir_all(&target);
        let _ = fs::remove_dir_all(&git);
        return Err(failure);
    }
    Ok(id)
}
/// Access to the database for one statement, so slow file work never holds it.
pub type DbGuard<'a> = Box<dyn std::ops::Deref<Target = Connection> + 'a>;

/// A column of `user_settings`.
#[derive(Clone, Copy)]
pub enum Setting {
    Theme,
    Tags,
    Editor,
}

impl Setting {
    fn column(self) -> &'static str {
        match self {
            Self::Theme => "theme",
            Self::Tags => "tags",
            Self::Editor => "editor",
        }
    }
}

pub fn setting(db: &Connection, user: i64, setting: Setting) -> Result<Option<String>, Failure> {
    let column = setting.column();
    db.query_row(
        &format!("SELECT {column} FROM user_settings WHERE user_id = ?1"),
        [user],
        |row| row.get(0),
    )
    .optional()
    .map(Option::flatten)
    .map_err(error)
}

pub fn set_setting(
    db: &Connection,
    user: i64,
    setting: Setting,
    value: &str,
) -> Result<(), Failure> {
    let column = setting.column();
    db.execute(
        &format!(
            "INSERT INTO user_settings (user_id, {column}) VALUES (?1, ?2)
             ON CONFLICT (user_id) DO UPDATE SET {column} = ?2"
        ),
        params![user, value],
    )
    .map_err(error)?;
    Ok(())
}

/// Separate editor settings into those of the project and those of the person.
pub fn split_settings(values: Map<String, Value>) -> (Map<String, Value>, Map<String, Value>) {
    values
        .into_iter()
        .partition(|(key, _)| PROJECT_SETTINGS.contains(&key.as_str()))
}

/// The settings a person sees in a project. None when neither has any.
pub fn join_settings(project: Option<Value>, person: Option<String>) -> Option<Value> {
    let mut values = match project {
        Some(Value::Object(values)) => split_settings(values).0,
        _ => Map::new(),
    };
    if let Some(Value::Object(own)) = person.and_then(|text| serde_json::from_str(&text).ok()) {
        values.extend(split_settings(own).1);
    }
    (!values.is_empty()).then_some(Value::Object(values))
}

// Build output, the index of a local workspace and a pinned TeX installation
// stay behind. The server compiles with its own TeX.
const SKIPPED_STATE: [&str; 6] = [
    "build",
    "dashboard.json",
    "last-opened",
    "library.json",
    "theme",
    "runtimes",
];

fn copy(from: &Path, to: &Path, skip: &dyn Fn(&str) -> bool) -> io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if skip(&name.to_string_lossy()) {
            continue;
        }
        let kind = entry.file_type()?;
        let target = to.join(&name);
        if kind.is_dir() {
            fs::create_dir(&target)?;
            copy(&entry.path(), &target, &|name| name.starts_with('.'))?;
        } else if kind.is_file() {
            // Links are left out: they can point outside the project.
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// Copy a local project with its history and comments into an empty folder.
fn copy_project(from: &Path, to: &Path) -> io::Result<()> {
    copy(from, to, &|name| {
        name.starts_with('.') || name.eq_ignore_ascii_case(FOLDER) || name == "Texium.runtime.lock"
    })?;
    let state = from.join(".texium");
    if fs::symlink_metadata(&state).is_ok_and(|meta| meta.is_dir()) {
        fs::create_dir(to.join(".texium"))?;
        copy(&state, &to.join(".texium"), &|name| {
            name.starts_with('.') || SKIPPED_STATE.contains(&name)
        })?;
    }
    Ok(())
}

/// Import the project at `path` and those in its "Texium Projects" folder.
/// Returns their names. The originals stay as they are.
pub fn import(
    data: &Path,
    db: &Connection,
    owner: &User,
    path: &Path,
    now: i64,
) -> Result<Vec<String>, Failure> {
    let is_project = |path: &Path| {
        fs::symlink_metadata(path.join(DEFAULT_SOURCE)).is_ok_and(|meta| meta.is_file())
    };
    let path = path
        .canonicalize()
        .map_err(|e| projects::bad(format!("Could not open {}: {e}", path.display())))?;
    let mut found: Vec<PathBuf> = Vec::new();
    if is_project(&path) {
        found.push(path.clone());
    }
    if let Ok(entries) = fs::read_dir(path.join(FOLDER)) {
        let mut inner: Vec<_> = entries
            .filter_map(|entry| entry.ok())
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .map(|entry| entry.path())
            .filter(|path| is_project(path))
            .collect();
        inner.sort();
        found.extend(inner);
    }
    if found.is_empty() {
        return Err(projects::bad(format!(
            "{} has no main.tex and no Texium projects.",
            path.display()
        )));
    }
    let mut names = Vec::new();
    for source in found {
        let meta = fs::read_to_string(source.join(".texium/dashboard.json"))
            .ok()
            .and_then(|raw| projects::metadata(&raw).ok());
        let folder = source.file_name().unwrap_or_default().to_string_lossy();
        let name = meta
            .as_ref()
            .and_then(|meta| meta["displayName"].as_str())
            .unwrap_or(&folder)
            .to_owned();
        let connection = || -> Result<DbGuard, Failure> { Ok(Box::new(db)) };
        let id = create(data, &connection, owner.id, &name, now, |to, _| {
            copy_project(&source, to).map_err(error)
        })?;
        if let Some(meta) = meta {
            file_under(db, &id, owner.id, &meta)?;
        }
        names.push(name);
    }
    // Keep tag colours, unless the person already chose some here.
    if setting(db, owner.id, Setting::Tags)?.is_none() {
        let saved = fs::read_to_string(path.join(".texium/library.json"))
            .ok()
            .and_then(|raw| projects::check_settings(&raw).ok());
        if let Some(saved) = saved {
            set_setting(db, owner.id, Setting::Tags, &saved["tags"].to_string())?;
        }
    }
    Ok(names)
}

pub struct Person {
    pub user: User,
    pub suspended: bool,
    pub activated: bool,
    pub projects: i64,
    pub last_seen: Option<i64>,
    /// False for people who signed up themselves.
    pub confirmed: bool,
}

/// Everyone with an account, for the administrator.
pub fn people(db: &Connection) -> Result<Vec<Person>, Failure> {
    let mut query = db
        .prepare(
            "SELECT *, password_hash IS NOT NULL AS activated,
                (SELECT COUNT(*) FROM projects WHERE owner_id = users.id) AS projects,
                (SELECT MAX(time) FROM audit WHERE user_id = users.id AND action = 'sign in') AS seen
             FROM users ORDER BY email",
        )
        .map_err(error)?;
    let rows = query
        .query_map([], |row| {
            Ok(Person {
                user: super::accounts::user(row)?,
                suspended: row.get("suspended")?,
                activated: row.get("activated")?,
                projects: row.get("projects")?,
                last_seen: row.get("seen")?,
                confirmed: row.get("email_confirmed")?,
            })
        })
        .map_err(error)?;
    rows.collect::<Result<_, _>>().map_err(error)
}

/// Delete an account without projects. Suspending keeps the account and its projects.
pub fn delete_person(db: &Connection, id: i64) -> Result<(), Failure> {
    let owned: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM projects WHERE owner_id = ?1",
            [id],
            |row| row.get(0),
        )
        .map_err(error)?;
    if owned > 0 {
        return Err((
            StatusCode::CONFLICT,
            format!("This person owns {owned} project(s). Suspend the account instead, so the projects stay."),
        ));
    }
    db.execute("DELETE FROM users WHERE id = ?1", [id])
        .map_err(error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{accounts, db::memory};
    use super::*;

    fn person(db: &Connection, email: &str) -> User {
        accounts::add_user(db, email, email, 1).unwrap();
        accounts::find(db, email).unwrap().unwrap().0
    }

    #[test]
    fn projects_are_private_and_filed_per_person() {
        let (temp, db) = (tempfile::tempdir().unwrap(), memory());
        let (ada, bo) = (person(&db, "ada@x"), person(&db, "bo@x"));
        let connection = || -> Result<DbGuard, Failure> { Ok(Box::new(&db)) };
        let make = |owner: &User| {
            create(temp.path(), &connection, owner.id, "Paper", 5, |dir, _| {
                fs::write(dir.join(DEFAULT_SOURCE), "x").map_err(error)
            })
            .unwrap()
        };
        let (first, second) = (make(&ada), make(&bo));
        assert_ne!(first, second);
        assert_eq!(
            access(&db, &first, ada.id).unwrap(),
            Some(("Paper".into(), Role::Owner))
        );
        assert_eq!(access(&db, &first, bo.id).unwrap(), None);
        assert_eq!(access(&db, "../etc", ada.id).unwrap(), None);
        file_under(
            &db,
            &first,
            ada.id,
            &json!({"status": "trash", "starred": true, "tags": ["a"]}),
        )
        .unwrap();
        mark_opened(&db, &first, ada.id, 9).unwrap();
        let listed = list(&db, ada.id).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(
            (listed[0].opened, &listed[0].meta["status"]),
            (9, &json!("trash"))
        );
        assert!(delete_person(&db, ada.id).is_err());

        // A failed start leaves neither files nor a database row.
        let failed = create(temp.path(), &connection, ada.id, "Bad", 5, |_, _| {
            Err(projects::bad("no"))
        });
        assert!(failed.is_err());
        assert_eq!(
            fs::read_dir(temp.path().join("projects")).unwrap().count(),
            2
        );
    }

    #[test]
    fn committed_deletion_can_finish_after_reopening_the_database() {
        let temp = tempfile::tempdir().unwrap();
        let data = temp.path().join("data");
        let _lock = super::super::db::lock(&data).unwrap();
        let mut db = super::super::db::open(&data, true).unwrap();
        let ada = person(&db, "ada@x");
        let bo = person(&db, "bo@x");
        let id = create(
            &data,
            &|| Ok(Box::new(&db)),
            ada.id,
            "Deleted paper",
            1,
            |dir, _| fs::write(dir.join(DEFAULT_SOURCE), "paper").map_err(error),
        )
        .unwrap();
        let retained = create(
            &data,
            &|| Ok(Box::new(&db)),
            ada.id,
            "Retained paper",
            1,
            |dir, _| fs::write(dir.join(DEFAULT_SOURCE), "keep").map_err(error),
        )
        .unwrap();
        let git = data.join("git").join(&id);
        fs::create_dir_all(&git).unwrap();
        fs::write(git.join("objects"), "history").unwrap();
        db.execute("INSERT INTO members (project_id,user_id,role,source,joined_at) VALUES (?1,?2,'editor','invite',1)", params![id, bo.id]).unwrap();
        assert_eq!(
            delete_project(&mut db, &id, ada.id, 2).unwrap_err().0,
            StatusCode::CONFLICT
        );
        file_under(
            &db,
            &id,
            ada.id,
            &json!({"status":"trash","starred":false,"tags":[]}),
        )
        .unwrap();
        assert_eq!(
            delete_project(&mut db, &id, bo.id, 2).unwrap_err().0,
            StatusCode::FORBIDDEN
        );
        delete_project(&mut db, &id, ada.id, 2).unwrap();
        assert!(access(&db, &id, ada.id).unwrap().is_none());
        assert!(access(&db, &id, bo.id).unwrap().is_none());
        assert!(data.join("projects").join(&id).is_dir() && git.is_dir());
        // Simulate an interruption immediately after the transaction, before
        // the worker has removed either directory.
        drop(db);
        let db = super::super::db::open(&data, false).unwrap();
        resume_deletions(&data, &db).unwrap();
        resume_deletions(&data, &db).unwrap();
        assert!(!data.join("projects").join(&id).exists() && !git.exists());
        assert!(data
            .join("projects")
            .join(&retained)
            .join(DEFAULT_SOURCE)
            .is_file());
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM deleted_projects", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert!(remove_deleted_files(&data, "../outside").is_err());
    }

    #[test]
    fn settings_split_between_project_and_person() {
        let values = json!({"mainFile": "a.tex", "size": "16", "stopOnError": true});
        let Value::Object(values) = values else {
            unreachable!()
        };
        let (project, person) = split_settings(values);
        assert_eq!(project.len(), 2);
        assert_eq!(person.len(), 1);
        // Neither side can smuggle in the settings of the other.
        let joined = join_settings(
            Some(json!({"mainFile": "a.tex", "size": "99"})),
            Some(json!({"size": "16", "mainFile": "b.tex"}).to_string()),
        );
        assert_eq!(joined, Some(json!({"mainFile": "a.tex", "size": "16"})));
        assert_eq!(join_settings(None, None), None);
    }

    #[test]
    fn import_copies_projects_without_links_or_build_output() {
        let (temp, db) = (tempfile::tempdir().unwrap(), memory());
        let ada = person(&db, "ada@x");
        let root = temp.path().join("paper");
        let write = |path: &str, text: &str| {
            let path = root.join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        write("main.tex", "root");
        write("parts/a.tex", "a");
        write("style.bst", "kept");
        write(".git/config", "left out");
        write(".texium/history/x/1.snapshot", "old");
        write(".texium/build/pdflatex/main.pdf", "left out");
        write(
            ".texium/dashboard.json",
            r#"{"status":"archived","starred":true,"tags":["t"],"displayName":"My paper"}"#,
        );
        write(
            ".texium/library.json",
            r##"{"name":"","tags":[{"name":"t","color":"#112233"}]}"##,
        );
        write("Texium Projects/Other/main.tex", "other");
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/hosts", root.join("link.tex")).unwrap();
        let data = temp.path().join("data");
        let names = import(&data, &db, &ada, &root, 3).unwrap();
        assert_eq!(names, ["My paper", "Other"]);
        let listed = list(&db, ada.id).unwrap();
        let copy = listed.iter().find(|p| p.name == "My paper").unwrap();
        assert_eq!(copy.meta["status"], "archived");
        let copied = data.join("projects").join(&copy.id);
        for kept in [
            "main.tex",
            "parts/a.tex",
            "style.bst",
            ".texium/history/x/1.snapshot",
        ] {
            assert!(copied.join(kept).is_file(), "{kept}");
        }
        for skipped in [
            "link.tex",
            ".git",
            ".texium/build",
            "Texium Projects",
            ".texium/dashboard.json",
        ] {
            assert!(
                fs::symlink_metadata(copied.join(skipped)).is_err(),
                "{skipped}"
            );
        }
        assert!(setting(&db, ada.id, Setting::Tags)
            .unwrap()
            .unwrap()
            .contains("#112233"));
        assert!(import(&data, &db, &ada, &temp.path().join("data"), 3).is_err());
    }
}
