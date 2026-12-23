//! Files produced by earlier compilations: list, download and clear them.
use super::{error, Failure, Session};
use axum::{
    extract::Path as Route,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Extension,
};
use std::{fs, io::Read, path::PathBuf, sync::Arc};

const ENGINES: [&str; 3] = ["pdflatex", "xelatex", "lualatex"];
const MAX_DOWNLOAD: u64 = 64 * 1024 * 1024;

pub(super) fn engine_dir(session: &Session, engine: &str) -> Option<PathBuf> {
    let build = session.root.join(".texium").join("build");
    let dir = build.join(engine);
    let real_dir = |path: &PathBuf| fs::symlink_metadata(path).is_ok_and(|m| m.is_dir());
    (ENGINES.contains(&engine) && real_dir(&session.root.join(".texium")) && real_dir(&build))
        .then_some(dir)
        .filter(real_dir)
}

fn visible(name: &str) -> bool {
    !name.starts_with('.') && !name.ends_with(".texium-inputs") && !name.contains(['/', '\\'])
}

pub(super) async fn list(Extension(session): Extension<Arc<Session>>) -> Result<String, Failure> {
    tokio::task::spawn_blocking(move || {
        let mut files = Vec::new();
        for engine in ENGINES {
            let Some(dir) = engine_dir(&session, engine) else {
                continue;
            };
            for entry in fs::read_dir(dir).map_err(error)? {
                let entry = entry.map_err(error)?;
                let Ok(name) = entry.file_name().into_string() else {
                    continue;
                };
                let meta = entry.metadata().map_err(error)?;
                if visible(&name) && entry.file_type().map_err(error)?.is_file() {
                    files.push(serde_json::json!({"engine":engine,"name":name,"size":meta.len()}));
                }
            }
        }
        files.sort_by_key(|f| (f["engine"].to_string(), f["name"].to_string()));
        Ok(serde_json::json!({ "files": files }).to_string())
    })
    .await
    .map_err(error)?
}

pub(super) async fn download(
    Extension(session): Extension<Arc<Session>>,
    Route((engine, name)): Route<(String, String)>,
) -> Result<Response, Failure> {
    tokio::task::spawn_blocking(move || {
        let missing = || (StatusCode::NOT_FOUND, "Output file not found.".to_owned());
        let dir = engine_dir(&session, &engine).ok_or_else(missing)?;
        if !visible(&name) {
            return Err(missing());
        }
        let path = dir.join(&name);
        let meta = fs::symlink_metadata(&path).map_err(|_| missing())?;
        if !meta.is_file() || meta.len() > MAX_DOWNLOAD {
            return Err(missing());
        }
        let mut bytes = Vec::new();
        fs::File::open(&path)
            .map_err(error)?
            .take(MAX_DOWNLOAD)
            .read_to_end(&mut bytes)
            .map_err(error)?;
        let mime = match path.extension().and_then(|e| e.to_str()) {
            Some("pdf") => "application/pdf",
            Some("log" | "aux" | "bbl" | "blg" | "toc" | "out" | "fls" | "lof" | "lot") => {
                "text/plain; charset=utf-8"
            }
            _ => "application/octet-stream",
        };
        Ok(([(header::CONTENT_TYPE, mime)], bytes).into_response())
    })
    .await
    .map_err(error)?
}

pub(super) async fn clear(
    Extension(session): Extension<Arc<Session>>,
) -> Result<StatusCode, Failure> {
    tokio::task::spawn_blocking(move || {
        let busy = || {
            (
                StatusCode::CONFLICT,
                "Wait for the current build to finish.".to_owned(),
            )
        };
        let _guard = session.writer.try_lock().map_err(|_| busy())?;
        if session.builds.lock().map_err(error)?.is_active() {
            return Err(busy());
        }
        for engine in ENGINES {
            if let Some(dir) = engine_dir(&session, engine) {
                fs::remove_dir_all(dir).map_err(error)?;
            }
        }
        *session.preview.lock().map_err(error)? = None;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
    .map_err(error)?
}
