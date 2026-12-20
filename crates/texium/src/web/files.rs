//! Project-relative file operations for the local editor.
use super::{error, read_source, revision, Failure, Session, DEFAULT_SOURCE};
use axum::{
    body::Bytes,
    extract::Path as Route,
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    Extension,
};
use std::{
    fs,
    io::{self, Write},
    path::Path,
    sync::Arc,
};

#[derive(Default)]
pub(super) struct Tree {
    pub files: Vec<String>,
    pub folders: Vec<String>,
    pub assets: Vec<String>,
    pub generation: u64,
}

pub(super) fn source(path: &str) -> bool {
    matches!(
        Path::new(path).extension().and_then(|s| s.to_str()),
        Some("tex" | "bib" | "cls" | "sty")
    )
}

pub(super) fn asset(path: &str) -> bool {
    matches!(
        Path::new(path)
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "gif" | "pdf" | "eps" | "svg" | "csv")
    )
}

impl Tree {
    pub fn scan(root: &Path, generation: u64) -> io::Result<Self> {
        let mut tree = Self {
            generation,
            files: vec![DEFAULT_SOURCE.into()],
            ..Self::default()
        };
        tree.collect(root, "")?;
        tree.files[1..].sort();
        tree.folders.sort();
        tree.assets.sort();
        Ok(tree)
    }
    fn collect(&mut self, root: &Path, dir: &str) -> io::Result<()> {
        for entry in fs::read_dir(root.join(dir))? {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if (dir.is_empty() && name.eq_ignore_ascii_case(super::projects::FOLDER))
                || name.starts_with('.')
                || name.contains('\\')
            {
                continue;
            }
            let path = if dir.is_empty() {
                name
            } else {
                format!("{dir}/{name}")
            };
            let kind = entry.file_type()?;
            if kind.is_dir() {
                self.collect(root, &path)?;
                self.folders.push(path);
            } else if kind.is_file() && path != DEFAULT_SOURCE {
                if source(&path) {
                    self.files.push(path)
                } else if asset(&path) {
                    self.assets.push(path)
                }
            }
        }
        Ok(())
    }
    pub fn check(&self, headers: &HeaderMap) -> Result<(), Failure> {
        let generation = headers
            .get("x-texium-tree")
            .map_or(Some(0), |v| v.to_str().ok()?.parse().ok());
        if generation != Some(self.generation) {
            return Err((
                StatusCode::CONFLICT,
                "Files changed in another tab. Copy your edits before reloading.".into(),
            ));
        }
        Ok(())
    }
}

fn invalid(message: &str) -> Failure {
    (StatusCode::BAD_REQUEST, message.into())
}

pub(super) fn validate_name(name: &str) -> Result<(), Failure> {
    if name
        .split('/')
        .next()
        .is_some_and(|s| s.eq_ignore_ascii_case(super::projects::FOLDER))
        || name.split('/').any(|part| {
            part.is_empty()
                || part.starts_with('.')
                || part.trim() != part
                || part.ends_with('.')
                || part.contains(['\\', ':'])
                || part.chars().any(char::is_control)
        })
    {
        return Err(invalid(
            "Use a relative project path without hidden files or reserved names.",
        ));
    }
    Ok(())
}

fn validate(root: &Path, name: &str) -> Result<(), Failure> {
    validate_name(name)?;
    if name == DEFAULT_SOURCE {
        return Err(invalid("The entry point is protected."));
    }
    let mut dir = root.to_owned();
    for part in Path::new(name).parent().unwrap().components() {
        dir.push(part);
        if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
            return Err(invalid("Choose an existing project folder."));
        }
    }
    Ok(())
}

fn vacant(path: &Path) -> Result<(), Failure> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(error(e)),
        Ok(_) => Err((StatusCode::CONFLICT, "That path already exists.".into())),
    }
}

// Listing another project's figures must not mark that project as recently opened.
pub(super) async fn figures(
    Extension(session): Extension<Arc<Session>>,
) -> Result<String, Failure> {
    let tree = session.tree.lock().map_err(error)?;
    Ok(serde_json::json!({"assets":tree.assets,"generation":tree.generation}).to_string())
}

pub(super) async fn figure(
    Extension(session): Extension<Arc<Session>>,
    Route(index): Route<usize>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let tree = session.tree.lock().map_err(error)?;
        tree.check(&headers)?;
        let name = tree
            .assets
            .get(index)
            .ok_or_else(|| (StatusCode::NOT_FOUND, "Figure not found.".to_owned()))?;
        validate(&session.root, name)?;
        let path = session.root.join(name);
        let mime = match path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("png") => "image/png",
            Some("jpg" | "jpeg") => "image/jpeg",
            Some("gif") => "image/gif",
            Some("pdf") => "application/pdf",
            Some("csv") => "text/csv; charset=utf-8",
            // Vector sources are offered for download only.
            _ => "application/octet-stream",
        };
        let meta = fs::symlink_metadata(&path).map_err(error)?;
        if !meta.is_file() || meta.len() > super::LIMIT as u64 {
            return Err(invalid("Preview requires a regular file up to 2 MiB."));
        }
        let mut bytes = Vec::new();
        fs::File::open(path)
            .map_err(error)?
            .take(super::LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(error)?;
        if bytes.len() > super::LIMIT {
            return Err(invalid("Figure exceeds the preview limit."));
        }
        Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response())
    })
    .await
    .map_err(error)?
}

pub(super) async fn update(
    Extension(session): Extension<Arc<Session>>,
    Route(path): Route<String>,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Result<String, Failure> {
    tokio::task::spawn_blocking(move || apply(&session, path, method, &headers, &body))
        .await
        .map_err(error)?
}

fn apply(
    session: &Session,
    path: String,
    method: Method,
    headers: &HeaderMap,
    body: &[u8],
) -> Result<String, Failure> {
    let _guard = session.writer.try_lock().map_err(|_| {
        (
            StatusCode::CONFLICT,
            "Wait for the current operation to finish.".to_owned(),
        )
    })?;
    let mut tree = session.tree.lock().map_err(error)?;
    tree.check(headers)?;
    super::live::write_all(session)?;
    let named = path.clone();
    let root = &session.root;
    let disk = root.join(&path);
    validate(root, &path)?;
    let mut next = Tree::scan(root, tree.generation + 1).map_err(error)?;
    // Re-indexing must never discard an open tab because a different
    // application removed its backing file.
    if next.files != tree.files || next.folders != tree.folders || next.assets != tree.assets {
        return Err((
            StatusCode::CONFLICT,
            "Files changed on disk. Copy your edits before reloading.".into(),
        ));
    }
    match method {
        Method::PUT => {
            vacant(&disk)?;
            if source(&path) {
                std::str::from_utf8(body).map_err(|_| invalid("Source files must be UTF-8."))?;
            } else if !asset(&path) {
                return Err(invalid("Unsupported file extension."));
            }
            let mut file = tempfile::NamedTempFile::new_in(root.join(&path).parent().unwrap())
                .map_err(error)?;
            file.write_all(body).map_err(error)?;
            file.persist_noclobber(&disk).map_err(error)?;
            if source(&path) {
                next.files.push(path)
            } else {
                next.assets.push(path)
            }
        }
        Method::POST => {
            vacant(&disk)?;
            fs::create_dir(&disk).map_err(error)?;
            next.folders.push(path);
        }
        Method::PATCH | Method::DELETE => {
            let folder = tree.folders.contains(&path);
            let meta = fs::symlink_metadata(&disk).map_err(|_| invalid("Unknown project path."))?;
            if !(folder && meta.is_dir()
                || meta.is_file() && (tree.files.contains(&path) || tree.assets.contains(&path)))
            {
                return Err(invalid("Unknown project path."));
            }
            if method == Method::PATCH {
                let target =
                    std::str::from_utf8(body).map_err(|_| invalid("Invalid destination."))?;
                validate(root, target)?;
                vacant(&root.join(target))?;
                if !folder && !(source(&path) && source(target) || asset(&path) && asset(target)) {
                    return Err(invalid("Keep a supported file extension."));
                }
                if folder && Path::new(target).starts_with(&path) {
                    return Err(invalid("Cannot move a folder into itself."));
                }
                fs::rename(&disk, root.join(target)).map_err(error)?;
                let prefix = format!("{path}/");
                for item in next
                    .files
                    .iter_mut()
                    .chain(&mut next.folders)
                    .chain(&mut next.assets)
                {
                    if *item == path || item.starts_with(&prefix) {
                        item.replace_range(..path.len(), target);
                    }
                }
            } else if folder {
                next.folders.retain(|p| p != &path);
                fs::remove_dir(&disk).map_err(|_| invalid("Only empty folders can be deleted."))?;
            } else {
                if source(&path)
                    && headers.get(header::IF_MATCH).is_none_or(|v| {
                        // A live editor knows only that its edits reached the server.
                        v != "*" && !read_source(&disk).is_ok_and(|s| v == revision(&s).as_str())
                    })
                {
                    return Err((
                        StatusCode::PRECONDITION_FAILED,
                        "File changed. Reload before deleting.".into(),
                    ));
                }
                fs::remove_file(&disk).map_err(error)?;
                next.files.retain(|p| p != &path);
                next.assets.retain(|p| p != &path);
            }
        }
        _ => unreachable!(),
    }
    *session.preview.lock().map_err(error)? = None;
    if method != Method::PUT {
        // Editors of a moved or deleted file load it again under its new name.
        super::live::forget(session, &named);
    }
    session.events.emit(
        serde_json::json!({"type": "tree", "generation": next.generation}),
        Some(headers),
    );
    next.files[1..].sort();
    next.assets.sort();
    next.folders.sort();
    *tree = next;
    Ok(serde_json::json!({"files":tree.files,"assets":tree.assets,"folders":tree.folders,"generation":tree.generation}).to_string())
}
