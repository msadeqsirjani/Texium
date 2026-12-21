//! Local projects are selected per request. The server never changes its working directory.
mod archive;
mod templates;
mod workspace;
use super::{error, files, read_source, Failure, Session, DEFAULT_SOURCE};
pub(super) use archive::{bundle, export, pack_all, review};
use axum::{
    extract::{Path as Route, State},
    http::StatusCode,
};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
pub(super) use templates::{create, fill};
pub(super) use workspace::{check_settings, is_theme, save_settings, save_theme, settings};

pub(in crate::web) const FOLDER: &str = "Texium Projects";
pub(in crate::web) const MAX_ARCHIVE: usize = 32 * 1024 * 1024;
const MAX_ENTRIES: usize = 1000;
struct Entry {
    name: String,
    root: PathBuf,
    recent: SystemTime,
    meta: serde_json::Value,
    session: Option<Arc<Session>>,
}
#[derive(Default)]
pub(super) struct Library(Mutex<HashMap<String, Entry>>);

pub(super) fn bad(message: impl ToString) -> Failure {
    (StatusCode::BAD_REQUEST, message.to_string())
}
fn real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

// Keep recency local to each project. A read-only project is still usable.
// The file holds the time in nanoseconds: file times on Linux tick only every
// few milliseconds, so two projects opened together could otherwise tie.
fn mark_opened(root: &Path) -> io::Result<()> {
    let dir = root.join(".texium");
    if !real_dir(&dir) {
        fs::create_dir(&dir)?;
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let mut file = tempfile::NamedTempFile::new_in(&dir)?;
    std::io::Write::write_all(&mut file, now.as_nanos().to_string().as_bytes())?;
    file.persist(dir.join("last-opened"))?;
    Ok(())
}

/// When a project was last opened, from `mark_opened`, or the time of its file.
fn opened_at(root: &Path) -> io::Result<SystemTime> {
    let marker = root.join(".texium/last-opened");
    let exact = read_source(&marker)
        .ok()
        .and_then(|text| text.trim().parse::<u64>().ok())
        .map(|nanos| UNIX_EPOCH + std::time::Duration::from_nanos(nanos));
    match exact {
        Some(time) => Ok(time),
        None => Ok(fs::symlink_metadata(&marker)
            .or_else(|_| fs::metadata(root.join(DEFAULT_SOURCE)))?
            .modified()
            .unwrap_or(UNIX_EPOCH)),
    }
}

impl Library {
    pub fn discover() -> io::Result<Self> {
        let library = Self::default();
        if Path::new(DEFAULT_SOURCE).try_exists()? {
            read_source(DEFAULT_SOURCE)?;
            library.register(PathBuf::from("."))?;
        }
        if real_dir(Path::new(FOLDER)) {
            for entry in fs::read_dir(FOLDER)? {
                let entry = entry?;
                if !entry.file_name().to_string_lossy().starts_with('.')
                    && entry.file_type()?.is_dir()
                    && fs::symlink_metadata(entry.path().join(DEFAULT_SOURCE))
                        .is_ok_and(|m| m.is_file())
                {
                    library.register(entry.path())?;
                }
            }
        }
        Ok(library)
    }

    fn register(&self, root: PathBuf) -> io::Result<String> {
        let name = root
            .canonicalize()?
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let id = if root == Path::new(".") {
            "root".to_string()
        } else {
            format!("{:x}", Sha256::digest(name.as_bytes()))
        };
        let recent = opened_at(&root)?;
        self.0
            .lock()
            .map_err(|_| io::Error::other("Project list unavailable"))?
            .insert(
                id.clone(),
                Entry {
                    meta: read_source(root.join(".texium/dashboard.json"))
                        .ok()
                        .and_then(|raw| metadata(&raw).ok())
                        .unwrap_or_else(|| serde_json::json!({})),
                    name,
                    root,
                    recent,
                    session: None,
                },
            );
        Ok(id)
    }

    /// The projects in use, to write their last edits before the server stops.
    pub fn sessions(&self) -> Vec<Arc<Session>> {
        let entries = self.0.lock().unwrap_or_else(|e| e.into_inner());
        entries
            .values()
            .filter_map(|entry| entry.session.clone())
            .collect()
    }

    pub fn open(&self, id: &str, mark: bool) -> Result<Arc<Session>, Failure> {
        let mut entries = self.0.lock().map_err(error)?;
        let missing = || (StatusCode::NOT_FOUND, "Project unavailable.".to_string());
        let entry = entries.get_mut(id).ok_or_else(missing)?;
        if id != "root" && (!real_dir(Path::new(FOLDER)) || !real_dir(&entry.root)) {
            return Err(missing());
        }
        if mark {
            entry.recent = SystemTime::now();
            let _ = mark_opened(&entry.root);
        }
        if let Some(session) = &entry.session {
            return Ok(session.clone());
        }
        let session = Arc::new(Session::open(entry.root.clone())?);
        entry.session = Some(session.clone());
        Ok(session)
    }
}

pub(super) fn metadata(raw: &str) -> Result<serde_json::Value, Failure> {
    let value: serde_json::Value = serde_json::from_str(raw).map_err(bad)?;
    let status = value["status"]
        .as_str()
        .filter(|s| matches!(*s, "active" | "archived" | "trash"))
        .ok_or_else(|| bad("Invalid project status"))?;
    let starred = value["starred"]
        .as_bool()
        .ok_or_else(|| bad("Invalid star"))?;
    let tags = value["tags"]
        .as_array()
        .filter(|a| {
            a.len() <= 32
                && a.iter().all(|tag| {
                    tag.as_str()
                        .is_some_and(|t| !t.trim().is_empty() && t.chars().count() <= 40)
                })
        })
        .ok_or_else(|| bad("Use up to 32 tags of 40 characters each"))?;
    let mut meta = serde_json::json!({"status":status,"starred":starred,"tags":tags});
    if let Some(name) = value.get("displayName") {
        let name = name
            .as_str()
            .map(str::trim)
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 160
                    && !s.contains(['/', '\\'])
                    && !s.chars().any(char::is_control)
            })
            .ok_or_else(|| bad("Use a project name up to 160 bytes without folder separators."))?;
        meta["displayName"] = name.into();
    }
    if let Some(value) = value.get("sharedBy") {
        let owner = value
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.chars().count() <= 80)
            .ok_or_else(|| bad("Enter the owner's name."))?;
        meta["sharedBy"] = owner.into();
    }
    Ok(meta)
}

pub(super) fn display_name(root: &Path) -> Option<String> {
    let raw = read_source(root.join(".texium/dashboard.json")).ok()?;
    metadata(&raw).ok()?["displayName"]
        .as_str()
        .map(String::from)
}

pub(super) async fn update(
    State(library): State<Arc<Library>>,
    Route(id): Route<String>,
    raw: String,
) -> Result<(), Failure> {
    let meta = metadata(&raw)?;
    let mut entries = library.0.lock().map_err(error)?;
    let missing = || (StatusCode::NOT_FOUND, "Project unavailable.".to_owned());
    let entry = entries.get_mut(&id).ok_or_else(missing)?;
    if id != "root" && (!real_dir(Path::new(FOLDER)) || !real_dir(&entry.root)) {
        return Err(missing());
    }
    let dir = entry.root.join(".texium");
    if !real_dir(&dir) {
        fs::create_dir(&dir).map_err(error)?;
    }
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(error)?;
    file.write_all(meta.to_string().as_bytes()).map_err(error)?;
    file.persist(dir.join("dashboard.json")).map_err(error)?;
    entry.meta = meta;
    Ok(())
}

pub(super) async fn list(State(library): State<Arc<Library>>) -> Result<String, Failure> {
    tokio::task::spawn_blocking(move || project_list(&library))
        .await
        .map_err(error)?
}

fn project_list(library: &Library) -> Result<String, Failure> {
    let mut items = {
        let entries = library.0.lock().map_err(error)?;
        entries.iter().map(|(id,item)|{
                let generation=item.session.as_ref().and_then(|s|s.tree.lock().ok().map(|tree|tree.generation)).unwrap_or_default();
                let name=item.meta["displayName"].as_str().unwrap_or(&item.name);
                (item.recent,item.root.clone(),serde_json::json!({"id":id,"name":name,"recent":item.recent.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis(),"meta":item.meta,"generation":generation}))
            }).collect::<Vec<_>>()
    };
    items.sort_by_key(|(recent, _, _)| std::cmp::Reverse(*recent));
    let projects = items
        .into_iter()
        .map(|(_, root, mut item)| {
            if !real_dir(&root) || (root != Path::new(".") && !real_dir(Path::new(FOLDER))) {
                return item;
            }
            summarize(&root, &mut item);
            item
        })
        .collect::<Vec<_>>();
    Ok(serde_json::json!(projects).to_string())
}

/// Add the time of the last change and the bibliographies to a project in a list.
pub(super) fn summarize(root: &Path, item: &mut serde_json::Value) {
    if let Ok(tree) = files::Tree::scan(root, 0) {
        let edited = tree
            .files
            .iter()
            .chain(&tree.assets)
            .filter_map(|name| fs::symlink_metadata(root.join(name)).ok()?.modified().ok())
            .max()
            .unwrap_or(UNIX_EPOCH);
        item["modified"] = serde_json::json!(edited
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis());
        item["bibliographies"] = serde_json::json!(tree
            .files
            .iter()
            .filter(|f| f.ends_with(".bib"))
            .collect::<Vec<_>>());
    }
}
