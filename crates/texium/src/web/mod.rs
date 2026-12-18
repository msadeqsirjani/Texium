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
    host: String,
    authorization: String,
    writer: Mutex<()>,
}

pub fn serve() -> io::Result<()> {
    read_source()?;
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|e| io::Error::other(e.to_string()))?;
    let token = format!("{:x}", Sha256::digest(key));
    tokio::runtime::Runtime::new()?.block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let host = listener.local_addr()?.to_string();
        let session = Arc::new(Session {
            host: host.clone(),
            authorization: format!("Bearer {token}"),
            writer: Mutex::new(()),
        });
        let app = Router::new()
            .route("/", get(|| async { Html(include_str!("index.html")) }))
            .route(
                "/editor.js",
                get(|| async {
                    (
                        [(header::CONTENT_TYPE, "text/javascript")],
                        include_str!("editor.js"),
                    )
                }),
            )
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
    headers.insert(header::CONTENT_SECURITY_POLICY, "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-src blob:; frame-ancestors 'none'; base-uri 'none'".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    res
}

fn read_source() -> io::Result<String> {
    let meta = fs::symlink_metadata(DEFAULT_SOURCE)?;
    if !meta.is_file() || meta.len() > LIMIT as u64 {
        return Err(io::Error::other(
            "main.tex must be a regular UTF-8 file up to 2 MiB",
        ));
    }
    fs::read_to_string(DEFAULT_SOURCE)
}

fn revision(text: &str) -> String {
    format!("\"{:x}\"", Sha256::digest(text))
}

fn error(e: impl std::fmt::Display) -> Failure {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

async fn source() -> Result<impl IntoResponse, Failure> {
    let text = read_source().map_err(error)?;
    Ok(([(header::ETAG, revision(&text))], text))
}

// Serialize writes and builds even if the requesting browser disconnects.
async fn change<T: Send + 'static>(
    session: Arc<Session>,
    headers: HeaderMap,
    action: impl FnOnce(String) -> Result<T, Failure> + Send + 'static,
) -> Result<T, Failure> {
    tokio::task::spawn_blocking(move || {
        let _guard = session.writer.try_lock().map_err(|_| {
            (
                StatusCode::CONFLICT,
                "A save or build is in progress.".into(),
            )
        })?;
        let current = read_source().map_err(error)?;
        if headers
            .get(header::IF_MATCH)
            .is_none_or(|tag| tag != revision(&current).as_str())
        {
            return Err((
                StatusCode::PRECONDITION_FAILED,
                "main.tex changed on disk. Copy your edits before reloading.".into(),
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
    change(session, headers, move |current| {
        let meta = fs::metadata(DEFAULT_SOURCE).map_err(error)?;
        if meta.permissions().readonly() {
            return Err((StatusCode::FORBIDDEN, "main.tex is read-only.".into()));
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
        let mut temp = tempfile::NamedTempFile::new_in(".").map_err(error)?;
        temp.write_all(text.as_bytes()).map_err(error)?;
        temp.as_file()
            .set_permissions(meta.permissions())
            .map_err(error)?;
        temp.as_file().sync_all().map_err(error)?;
        temp.persist(DEFAULT_SOURCE).map_err(error)?;
        Ok(([(header::ETAG, revision(&text))], "Saved"))
    })
    .await
}

async fn build(
    State(session): State<Arc<Session>>,
    headers: HeaderMap,
    engine: String,
) -> Result<impl IntoResponse, Failure> {
    change(session, headers, move |_| {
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
                .find(|line| line.starts_with('!') || line.contains("main.tex:"))
                .unwrap_or("");
            return Err((StatusCode::UNPROCESSABLE_ENTITY, format!("{e}\n{detail}")));
        }
        let pdf = fs::read(job.pdf()).map_err(error)?;
        Ok(([(header::CONTENT_TYPE, "application/pdf")], pdf))
    })
    .await
}
