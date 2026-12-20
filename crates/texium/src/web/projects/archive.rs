//! ZIP export and import of project sources and review threads.
use super::super::comments;
use super::super::{error, files, Failure, Session, DEFAULT_SOURCE, LIMIT};
use super::*;
use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Extension,
};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::Path,
    sync::Arc,
};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

pub(in crate::web) async fn bundle(
    State(library): State<Arc<Library>>,
    body: String,
) -> Result<impl IntoResponse, Failure> {
    let projects: Vec<(String, u64)> = serde_json::from_str(&body).map_err(bad)?;
    if projects.is_empty() || projects.len() > 100 {
        return Err(bad("Choose between 1 and 100 projects."));
    }
    let bytes = tokio::task::spawn_blocking(move || {
        let mut chosen = Vec::new();
        for (id, generation) in projects {
            let session = library.open(&id, false)?;
            let name = session
                .root
                .canonicalize()
                .map_err(error)?
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            chosen.push((name, session, generation));
        }
        pack_all(&chosen)
    })
    .await
    .map_err(error)??;
    Ok(([(header::CONTENT_TYPE, "application/zip")], bytes))
}

/// One ZIP that holds a ZIP of each project.
pub(in crate::web) fn pack_all(
    projects: &[(String, Arc<Session>, u64)],
) -> Result<Vec<u8>, Failure> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let mut remaining = MAX_ARCHIVE;
    for (number, (name, session, generation)) in projects.iter().enumerate() {
        let mut headers = HeaderMap::new();
        headers.insert("x-texium-tree", (*generation).into());
        let bytes = pack(session, &headers, false)?;
        if bytes.len() > remaining {
            return Err(bad("Choose fewer projects. The download limit is 32 MiB."));
        }
        remaining -= bytes.len();
        writer
            .start_file(
                format!("{}-{}.zip", number + 1, name),
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
            )
            .map_err(error)?;
        writer.write_all(&bytes).map_err(error)?;
    }
    Ok(writer.finish().map_err(error)?.into_inner())
}

pub(super) fn unpack(root: &Path, body: &[u8]) -> Result<(), Failure> {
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

pub(in crate::web) async fn export(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Failure> {
    let bytes = tokio::task::spawn_blocking(move || pack(&session, &headers, false))
        .await
        .map_err(error)??;
    Ok(([(header::CONTENT_TYPE, "application/zip")], bytes))
}

pub(in crate::web) async fn review(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Failure> {
    let bytes = tokio::task::spawn_blocking(move || pack(&session, &headers, true))
        .await
        .map_err(error)??;
    Ok(([(header::CONTENT_TYPE, "application/zip")], bytes))
}

pub(super) fn pack(
    session: &Session,
    headers: &HeaderMap,
    review: bool,
) -> Result<Vec<u8>, Failure> {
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
