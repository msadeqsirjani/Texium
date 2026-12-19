//! Local projects are selected per request. The server never changes its working directory.
use super::comments;
use super::{error, files, read_source, Failure, Session, DEFAULT_SOURCE, LIMIT};
use axum::{
    body::Bytes,
    extract::{Path as Route, State},
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Extension,
};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{self, Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

pub(super) const FOLDER: &str = "Texium Projects";
pub(super) const MAX_ARCHIVE: usize = 32 * 1024 * 1024;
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

fn bad(message: impl ToString) -> Failure {
    (StatusCode::BAD_REQUEST, message.to_string())
}
fn real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

// Keep recency local to each project. A read-only project is still usable.
fn mark_opened(root: &Path) -> io::Result<()> {
    let dir = root.join(".texium");
    if !real_dir(&dir) {
        fs::create_dir(&dir)?;
    }
    tempfile::NamedTempFile::new_in(&dir)?.persist(dir.join("last-opened"))?;
    Ok(())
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
        let recent = fs::symlink_metadata(root.join(".texium/last-opened"))
            .or_else(|_| fs::metadata(root.join(DEFAULT_SOURCE)))?
            .modified()
            .unwrap_or(UNIX_EPOCH);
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
        read_source(entry.root.join(DEFAULT_SOURCE)).map_err(error)?;
        let session = Arc::new(Session {
            root: entry.root.clone(),
            tree: Mutex::new(files::Tree::scan(&entry.root, 0).map_err(error)?),
            writer: Mutex::new(()),
            comment_writer: Mutex::new(()),
            active: Mutex::default(),
            report: Mutex::default(),
            preview: Mutex::default(),
        });
        entry.session = Some(session.clone());
        Ok(session)
    }
}

fn metadata(raw: &str) -> Result<serde_json::Value, Failure> {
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

pub(super) async fn settings() -> Result<String, Failure> {
    let file = Path::new(".texium/library.json");
    if !file.exists() {
        return Ok("{}".into());
    }
    read_source(file).map_err(error)
}

pub(super) async fn save_settings(body: String) -> Result<(), Failure> {
    let data: serde_json::Value = serde_json::from_str(&body).map_err(bad)?;
    let tags = data["tags"]
        .as_array()
        .ok_or_else(|| bad("Invalid tags."))?;
    if body.len() > 65536
        || tags.len() > 256
        || tags.iter().any(|t| {
            t["name"]
                .as_str()
                .is_none_or(|n| n.trim().is_empty() || n.chars().count() > 40)
                || t["color"].as_str().is_none_or(|c| {
                    c.len() != 7
                        || !c.starts_with('#')
                        || !c[1..].bytes().all(|b| b.is_ascii_hexdigit())
                })
        })
        || data["name"].as_str().is_none_or(|n| n.chars().count() > 80)
    {
        return Err(bad("Invalid workspace name or tag list."));
    }
    save_workspace("library.json", &body)
}

pub(super) async fn save_theme(body: String) -> Result<(), Failure> {
    if !matches!(body.as_str(), "light" | "dark" | "system") {
        return Err(bad("Invalid theme."));
    }
    save_workspace("theme", &body)
}

fn save_workspace(name: &str, body: &str) -> Result<(), Failure> {
    let dir = Path::new(".texium");
    if !real_dir(dir) {
        fs::create_dir(dir).map_err(error)?;
    }
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(error)?;
    file.write_all(body.as_bytes()).map_err(error)?;
    file.persist(dir.join(name)).map_err(error)?;
    Ok(())
}

pub(super) async fn bundle(
    State(library): State<Arc<Library>>,
    body: String,
) -> Result<impl IntoResponse, Failure> {
    let projects: Vec<(String, u64)> = serde_json::from_str(&body).map_err(bad)?;
    if projects.is_empty() || projects.len() > 100 {
        return Err(bad("Choose between 1 and 100 projects."));
    }
    let bytes = tokio::task::spawn_blocking(move || {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let mut remaining = MAX_ARCHIVE;
        for (number, (id, generation)) in projects.iter().enumerate() {
            let session = library.open(id, false)?;
            let mut headers = HeaderMap::new();
            headers.insert("x-texium-tree", (*generation).into());
            let bytes = pack(&session, &headers, false)?;
            if bytes.len() > remaining {
                return Err(bad("Choose fewer projects. The download limit is 32 MiB."));
            }
            remaining -= bytes.len();
            let name = session
                .root
                .canonicalize()
                .map_err(error)?
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            writer
                .start_file(
                    format!("{}-{}.zip", number + 1, name),
                    SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
                )
                .map_err(error)?;
            writer.write_all(&bytes).map_err(error)?;
        }
        Ok(writer.finish().map_err(error)?.into_inner())
    })
    .await
    .map_err(error)??;
    Ok(([(header::CONTENT_TYPE, "application/zip")], bytes))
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
            if let Ok(tree) = files::Tree::scan(&root, 0) {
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
            item
        })
        .collect::<Vec<_>>();
    Ok(serde_json::json!(projects).to_string())
}

pub(super) async fn create(
    State(library): State<Arc<Library>>,
    Route((template, name)): Route<(String, String)>,
    body: Bytes,
) -> Result<String, Failure> {
    tokio::task::spawn_blocking(move || create_project(&library, &template, &name, &body))
        .await
        .map_err(error)?
}
fn create_project(
    library: &Library,
    template: &str,
    name: &str,
    body: &[u8],
) -> Result<String, Failure> {
    files::validate_name(name)?;
    if name.contains('/') || name.len() > 160 {
        return Err(bad("Use a single folder name up to 160 bytes."));
    }
    let base = Path::new(FOLDER);
    if !real_dir(base) {
        fs::create_dir(base).map_err(error)?;
    }
    let target = base.join(name);
    let vacant = || match fs::symlink_metadata(&target) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        _ => Err((
            StatusCode::CONFLICT,
            "That project name is already in use.".to_string(),
        )),
    };
    vacant()?;
    let stage = tempfile::tempdir_in(base).map_err(error)?;
    let root = stage.path();
    match template {
        "blank" => {
            texium_core::init(root).map_err(error)?;
        }
        "article" => {
            fs::write(
                root.join(DEFAULT_SOURCE),
                r"\documentclass{article}
\title{Research notes}
\author{Your name}
\begin{document}
\maketitle
\begin{abstract}
Summarize the question and your main finding.
\end{abstract}
\input{sections/introduction}
\section{Results}
Describe your findings here.
\end{document}
",
            )
            .map_err(error)?;
            fs::create_dir(root.join("sections")).map_err(error)?;
            fs::write(
                root.join("sections/introduction.tex"),
                r"\section{Introduction}
Introduce your research question here.
",
            )
            .map_err(error)?;
        }
        "report" => fs::write(
            root.join(DEFAULT_SOURCE),
            r"\documentclass{report}
\title{Project report}
\author{Your name}
\begin{document}
\maketitle
\tableofcontents
\chapter{Overview}
Describe the goals of the project.
\chapter{Methods}
Describe the approach.
\chapter{Conclusions}
Summarize the results.
\end{document}
",
        )
        .map_err(error)?,
        "import" => {
            fs::create_dir(root.join(".texium")).map_err(error)?;
            unpack(root, body)?;
            fs::write(root.join(".texium/editor.json"), r#"{"onOpen":false}"#).map_err(error)?;
        }
        _ => return Err(bad("Unknown template.")),
    }
    vacant()?;
    fs::rename(root, &target).map_err(error)?;
    let id = library.register(target).map_err(error)?;
    Ok(serde_json::json!({"id":id}).to_string())
}

fn unpack(root: &Path, body: &[u8]) -> Result<(), Failure> {
    let mut archive =
        ZipArchive::new(Cursor::new(body)).map_err(|_| bad("Choose a valid ZIP archive."))?;
    if archive.len() > MAX_ENTRIES {
        return Err(bad("A project can contain at most 1,000 entries."));
    }
    let mut remaining = MAX_ARCHIVE;
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(bad)?;
        let name = entry.name().trim_end_matches('/').to_string();
        files::validate_name(&name)?;
        if entry.is_symlink() || entry.enclosed_name().is_none() || name.split('/').count() > 32 {
            return Err(bad("Unsafe ZIP entry."));
        }
        let path = root.join(&name);
        if entry.is_dir() {
            fs::create_dir_all(&path).map_err(bad)?;
            continue;
        }
        if name != comments::ENTRY && !files::source(&name) && !files::asset(&name) {
            return Err(bad(format!("Unsupported project file: {name}")));
        }
        let mut bytes = Vec::new();
        entry
            .take((LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(bad)?;
        if bytes.len() > LIMIT || bytes.len() > remaining {
            return Err(bad("ZIP limit exceeded (2 MiB per file, 32 MiB total)."));
        }
        remaining -= bytes.len();
        if files::source(&name) && std::str::from_utf8(&bytes).is_err() {
            return Err(bad("Sources must be UTF-8."));
        }
        let path = if name == comments::ENTRY {
            comments::validate(&bytes)?;
            root.join(".texium/comments.json")
        } else {
            path
        };
        fs::create_dir_all(path.parent().unwrap()).map_err(bad)?;
        fs::File::create_new(path)
            .map_err(bad)?
            .write_all(&bytes)
            .map_err(error)?;
    }
    if !root.join(DEFAULT_SOURCE).is_file() {
        return Err(bad("The ZIP must contain main.tex at its root."));
    }
    Ok(())
}

pub(super) async fn export(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Failure> {
    let bytes = tokio::task::spawn_blocking(move || pack(&session, &headers, false))
        .await
        .map_err(error)??;
    Ok(([(header::CONTENT_TYPE, "application/zip")], bytes))
}
pub(super) async fn review(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Failure> {
    let bytes = tokio::task::spawn_blocking(move || pack(&session, &headers, true))
        .await
        .map_err(error)??;
    Ok(([(header::CONTENT_TYPE, "application/zip")], bytes))
}
fn pack(session: &Session, headers: &HeaderMap, review: bool) -> Result<Vec<u8>, Failure> {
    let _lock = session.writer.try_lock().map_err(|_| {
        (
            StatusCode::CONFLICT,
            "Wait for the current operation to finish.".to_owned(),
        )
    })?;
    let tree = session.tree.lock().map_err(error)?;
    tree.check(headers)?;
    if tree.files.len() + tree.assets.len() + tree.folders.len() + usize::from(review) > MAX_ENTRIES
    {
        return Err(bad("Too many project files."));
    }
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for folder in &tree.folders {
        files::validate_name(folder)?;
        writer
            .add_directory(format!("{folder}/"), options)
            .map_err(error)?;
    }
    let mut remaining = MAX_ARCHIVE;
    for name in tree.files.iter().chain(&tree.assets) {
        files::validate_name(name)?;
        let path = session.root.join(name);
        if path
            .ancestors()
            .skip(1)
            .filter(|p| !p.as_os_str().is_empty())
            .any(|p| !real_dir(p))
            || !fs::symlink_metadata(&path).map_err(error)?.is_file()
        {
            return Err(bad("File tree changed. Reload before exporting."));
        }
        let mut bytes = Vec::new();
        fs::File::open(path)
            .map_err(error)?
            .take((LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(error)?;
        if bytes.len() > LIMIT || bytes.len() > remaining {
            return Err(bad("ZIP limit exceeded (2 MiB per file, 32 MiB total)."));
        }
        remaining -= bytes.len();
        if files::source(name) && std::str::from_utf8(&bytes).is_err() {
            return Err(bad(format!("Source must be UTF-8: {name}")));
        }
        writer.start_file(name, options).map_err(error)?;
        writer.write_all(&bytes).map_err(error)?;
    }
    if review {
        let body = comments::read(&session.root)?;
        if body.len() > remaining {
            return Err(bad("Project and comments exceed 32 MiB."));
        }
        writer.start_file(comments::ENTRY, options).map_err(error)?;
        writer.write_all(body.as_bytes()).map_err(error)?;
    }
    let bytes = writer.finish().map_err(error)?.into_inner();
    if bytes.len() > MAX_ARCHIVE {
        return Err(bad("Compressed project exceeds 32 MiB."));
    }
    Ok(bytes)
}
