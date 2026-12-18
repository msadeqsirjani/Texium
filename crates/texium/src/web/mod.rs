//! Single-user editor for a trusted local project. Never expose a directory route.
use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Router,
};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use texium_core::{Build, BuildMode, DEFAULT_SOURCE};

const LIMIT: usize = 2 * 1024 * 1024;
type Failure = (StatusCode, String);

struct Session {
    files: Vec<String>,
    host: String,
    authorization: String,
    writer: Mutex<()>,
}

pub fn serve() -> io::Result<()> {
    read_source(DEFAULT_SOURCE)?;
    let mut files = vec![DEFAULT_SOURCE.to_owned()];
    collect_files(Path::new(""), &mut files)?;
    files[1..].sort();
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|e| io::Error::other(e.to_string()))?;
    let token = format!("{:x}", Sha256::digest(key));
    tokio::runtime::Runtime::new()?.block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let host = listener.local_addr()?.to_string();
        let session = Arc::new(Session {
            files,
            host: host.clone(),
            authorization: format!("Bearer {token}"),
            writer: Mutex::new(()),
        });
        let app = Router::new()
            .route("/", get(|| async { Html(include_str!("index.html")) }))
            .route("/api/project", get(project))
            .route("/{asset}", get(asset))
            .route("/api/source", get(source).put(save))
            .route("/api/build", post(build))
            .layer(DefaultBodyLimit::max(LIMIT))
            .layer(middleware::from_fn_with_state(session.clone(), guard))
            .with_state(session);
        println!("Open http://{host}/#{token}");
        println!("Trusted local project only. Keep this URL private. Press Ctrl+C to stop.");
        axum::serve(listener, app).await
    })
}

async fn guard(State(session): State<Arc<Session>>, req: Request, next: Next) -> Response {
    let headers = req.headers();
    if headers
        .get(header::HOST)
        .is_none_or(|h| h != session.host.as_str())
        || headers
            .get(header::ORIGIN)
            .is_some_and(|o| o != format!("http://{}", session.host).as_str())
        || (req.uri().path().starts_with("/api/")
            && headers
                .get(header::AUTHORIZATION)
                .is_none_or(|h| h != session.authorization.as_str()))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(header::CONTENT_SECURITY_POLICY, "default-src 'none'; script-src 'self'; worker-src 'self'; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src blob:; frame-ancestors 'none'; base-uri 'none'".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    res
}

async fn asset(axum::extract::Path(name): axum::extract::Path<String>) -> Response {
    let data = match name.as_str() {
        "compare.js" => include_str!("compare.js"),
        "editor.js" => include_str!("editor.js"),
        "editor.css" => include_str!("editor.css"),
        "codemirror.js" => include_str!("vendor/codemirror.js"),
        "codemirror.css" => include_str!("vendor/codemirror.css"),
        "stex.js" => include_str!("vendor/stex.js"),
        "active-line.js" => include_str!("vendor/active-line.js"),
        "pdf.min.mjs" => include_str!("vendor/pdf.min.mjs"),
        "pdf.worker.min.mjs" => include_str!("vendor/pdf.worker.min.mjs"),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let mime = if name.ends_with(".css") {
        "text/css"
    } else {
        "text/javascript"
    };
    ([(header::CONTENT_TYPE, mime)], data).into_response()
}

async fn project(State(session): State<Arc<Session>>) -> Result<String, Failure> {
    let dir = std::env::current_dir().map_err(error)?;
    Ok(serde_json::json!({
        "name": dir.file_name().unwrap_or_default().to_string_lossy(),
        "files": session.files,
    })
    .to_string())
}

fn collect_files(dir: &Path, files: &mut Vec<String>) -> io::Result<()> {
    for entry in fs::read_dir(Path::new(".").join(dir))? {
        let entry = entry?;
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let path = dir.join(name);
        let kind = entry.file_type()?;
        if kind.is_dir() {
            collect_files(&path, files)?;
        } else if kind.is_file()
            && path != Path::new(DEFAULT_SOURCE)
            && matches!(
                path.extension().and_then(|s| s.to_str()),
                Some("tex" | "bib" | "sty" | "cls")
            )
        {
            if let Some(name) = path.to_str() {
                files.push(name.to_owned());
            }
        }
    }
    Ok(())
}

fn selected(session: &Session, headers: &HeaderMap) -> Result<String, Failure> {
    let Some(value) = headers.get("x-texium-file") else {
        return Ok(DEFAULT_SOURCE.to_owned());
    };
    value
        .to_str()
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .and_then(|i| session.files.get(i))
        .cloned()
        .ok_or((StatusCode::NOT_FOUND, "Unknown file".into()))
}

fn read_source(path: &str) -> io::Result<String> {
    for parent in Path::new(path)
        .ancestors()
        .skip(1)
        .filter(|p| !p.as_os_str().is_empty())
    {
        if !fs::symlink_metadata(parent)?.is_dir() {
            return Err(io::Error::other("Invalid project directory"));
        }
    }
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() > LIMIT as u64 {
        return Err(io::Error::other(
            "Source must be a regular UTF-8 file up to 2 MiB",
        ));
    }
    fs::read_to_string(path)
}

fn revision(text: &str) -> String {
    format!("\"{:x}\"", Sha256::digest(text))
}

fn error(e: impl std::fmt::Display) -> Failure {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

async fn source(
    State(session): State<Arc<Session>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Failure> {
    let text = read_source(&selected(&session, &headers)?).map_err(error)?;
    Ok(([(header::ETAG, revision(&text))], text))
}

// Serialize writes and builds even if the requesting browser disconnects.
async fn change<T: Send + 'static>(
    session: Arc<Session>,
    headers: HeaderMap,
    path: String,
    action: impl FnOnce(String) -> Result<T, Failure> + Send + 'static,
) -> Result<T, Failure> {
    tokio::task::spawn_blocking(move || {
        let _guard = session.writer.try_lock().map_err(|_| {
            (
                StatusCode::CONFLICT,
                "A save or build is in progress.".into(),
            )
        })?;
        let current = read_source(&path).map_err(error)?;
        if headers
            .get(header::IF_MATCH)
            .is_none_or(|tag| tag != revision(&current).as_str())
        {
            return Err((
                StatusCode::PRECONDITION_FAILED,
                "Source changed on disk. Copy your edits before reloading.".into(),
            ));
        }
        action(current)
    })
    .await
    .map_err(error)?
}

async fn save(
    State(session): State<Arc<Session>>,
    headers: HeaderMap,
    body: String,
) -> Result<impl IntoResponse, Failure> {
    let path = selected(&session, &headers)?;
    change(session, headers, path.clone(), move |current| {
        let meta = fs::metadata(&path).map_err(error)?;
        if meta.permissions().readonly() {
            return Err((StatusCode::FORBIDDEN, "Source is read-only.".into()));
        }
        let text = if current.contains("\r\n") {
            body.replace("\r\n", "\n").replace('\n', "\r\n")
        } else {
            body
        };
        if text.len() > LIMIT {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                "Source exceeds 2 MiB.".into(),
            ));
        }
        let mut temp =
            tempfile::NamedTempFile::new_in(Path::new(".").join(&path).parent().unwrap())
                .map_err(error)?;
        temp.write_all(text.as_bytes()).map_err(error)?;
        temp.as_file()
            .set_permissions(meta.permissions())
            .map_err(error)?;
        temp.as_file().sync_all().map_err(error)?;
        temp.persist(&path).map_err(error)?;
        Ok(([(header::ETAG, revision(&text))], "Saved"))
    })
    .await
}

async fn build(
    State(session): State<Arc<Session>>,
    headers: HeaderMap,
    engine: String,
) -> Result<impl IntoResponse, Failure> {
    change(session, headers, DEFAULT_SOURCE.to_owned(), move |_| {
        let engine = if engine.is_empty() {
            None
        } else {
            Some(
                engine
                    .parse()
                    .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?,
            )
        };
        let job = Build::from_project(Path::new(DEFAULT_SOURCE), engine).map_err(error)?;
        if let Err(e) = job.run(BuildMode::Once) {
            let log = fs::read_to_string(job.pdf().with_extension("log")).unwrap_or_default();
            let detail = log
                .lines()
                .find(|line| {
                    line.split_once(".tex:").is_some_and(|(_, rest)| {
                        rest.split_once(':')
                            .is_some_and(|(n, _)| n.parse::<usize>().is_ok())
                    })
                })
                .or_else(|| log.lines().find(|line| line.starts_with('!')))
                .unwrap_or("");
            return Err((StatusCode::UNPROCESSABLE_ENTITY, format!("{e}\n{detail}")));
        }
        let pdf = fs::read(job.pdf()).map_err(error)?;
        Ok(([(header::CONTENT_TYPE, "application/pdf")], pdf))
    })
    .await
}
