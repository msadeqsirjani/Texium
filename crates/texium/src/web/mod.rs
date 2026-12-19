//! Single-user editor for a trusted local project. Never expose a directory route.
mod comments;
mod files;
mod history;
mod output;
mod projects;
mod sync;
mod tools;

use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Extension, Router,
};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use texium_core::{Build, BuildError, CompileOptions, DEFAULT_SOURCE};

const LIMIT: usize = 2 * 1024 * 1024;
type Failure = (StatusCode, String);

struct Session {
    tree: Mutex<files::Tree>,
    root: std::path::PathBuf,
    writer: Mutex<()>,
    comment_writer: Mutex<()>,
    active: Mutex<Option<(String, Arc<AtomicBool>)>>,
    report: Mutex<(u64, String)>,
    preview: Mutex<Option<(u64, std::path::PathBuf)>>,
}

pub fn serve() -> io::Result<()> {
    let library = Arc::new(projects::Library::discover()?);
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|e| io::Error::other(e.to_string()))?;
    let token = format!("{:x}", Sha256::digest(key));
    tokio::runtime::Runtime::new()?.block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let host = listener.local_addr()?.to_string();
        let auth = Arc::new(Auth {
            host: host.clone(),
            authorization: format!("Bearer {token}"),
            library: library.clone(),
        });
        let app = Router::new()
            .route(
                "/",
                get(|| async {
                    let theme = read_source(".texium/theme").unwrap_or_default();
                    let mode = match theme.as_str() {
                        "light" => "light",
                        "dark" => "dark",
                        _ => "system",
                    };
                    let page = embedded("index.html").map_or("", |(_, data)| {
                        std::str::from_utf8(data).unwrap_or_default()
                    });
                    Html(page.replace(r#"data-theme="system""#, &format!(r#"data-theme="{mode}""#)))
                }),
            )
            .route(
                "/api/projects/theme",
                axum::routing::put(projects::save_theme),
            )
            .route("/api/projects", get(projects::list).post(projects::bundle))
            .route(
                "/api/projects/settings",
                get(projects::settings).put(projects::save_settings),
            )
            .route(
                "/api/projects/{id}",
                axum::routing::put(projects::update).layer(DefaultBodyLimit::max(16384)),
            )
            .route(
                "/api/projects/{template}/{name}",
                post(projects::create).layer(DefaultBodyLimit::max(projects::MAX_ARCHIVE)),
            )
            .route("/api/document/{format}", get(tools::document))
            .route("/api/comments", get(comments::list).put(comments::save))
            .route("/api/review", get(projects::review))
            .route("/api/archive", get(projects::export))
            .route("/api/project", get(project))
            .route("/{asset}", get(asset))
            .route("/api/history", get(history::list))
            .route("/api/history/{id}", get(history::snapshot))
            .route("/api/history/labels", get(history::labels))
            .route(
                "/api/history/{id}/label",
                axum::routing::put(history::set_label),
            )
            .route("/api/figures", get(files::figures))
            .route("/api/figure/{index}", get(files::figure))
            .route("/api/source", get(source).put(save))
            .route(
                "/api/files/{*path}",
                axum::routing::put(files::update)
                    .post(files::update)
                    .patch(files::update)
                    .delete(files::update),
            )
            .route("/api/output", get(output::list).delete(output::clear))
            .route("/api/output/{engine}/{name}", get(output::download))
            .route("/api/build", post(build))
            .route("/api/build/{id}", axum::routing::delete(cancel_build))
            .route("/api/report/{id}", get(report))
            .route("/api/sync/{id}/view/{line}", get(sync::view))
            .route("/api/sync/{id}/edit/{page}/{x}/{y}", get(sync::edit))
            .route("/api/preferences", axum::routing::put(preferences))
            .layer(DefaultBodyLimit::max(LIMIT))
            .layer(middleware::from_fn_with_state(auth, guard))
            .with_state(library);
        println!("Open http://{host}/#{token}");
        println!("Trusted local project only. Keep this URL private. Press Ctrl+C to stop.");
        axum::serve(listener, app).await
    })
}

struct Auth {
    host: String,
    authorization: String,
    library: Arc<projects::Library>,
}

async fn guard(State(session): State<Arc<Auth>>, mut req: Request, next: Next) -> Response {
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
    let path = req.uri().path();
    let image_worker = path == "/image-import.js";
    if path.starts_with("/api/") && path != "/api/projects" && !path.starts_with("/api/projects/") {
        let id = match headers.get("x-texium-project") {
            None => "root",
            Some(value) => value.to_str().unwrap_or(""),
        };
        match session.library.open(id, path == "/api/project") {
            Ok(project) => {
                req.extensions_mut().insert(project);
            }
            Err(failure) => return failure.into_response(),
        }
    }
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(header::CONTENT_SECURITY_POLICY, "default-src 'none'; script-src 'self'; worker-src 'self'; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src blob:; frame-ancestors 'none'; base-uri 'none'".parse().unwrap());
    if image_worker {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; connect-src https:".parse().unwrap(),
        );
    }
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    res
}

include!(concat!(env!("OUT_DIR"), "/assets.rs"));

fn embedded(name: &str) -> Option<(&'static str, &'static [u8])> {
    ASSETS
        .iter()
        .find(|(file, _, _)| *file == name)
        .map(|(_, mime, data)| (*mime, *data))
}

async fn asset(axum::extract::Path(name): axum::extract::Path<String>) -> Response {
    match embedded(&name).filter(|_| name != "index.html") {
        Some((mime, data)) => ([(header::CONTENT_TYPE, mime)], data).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Compile choices that the editor saves in `.texium/editor.json`.
struct Compile {
    main: String,
    options: CompileOptions,
}

/// Fall back to main.tex unless the saved main document is an indexed top-level source.
fn compile_settings(session: &Session) -> Result<Compile, Failure> {
    let prefs = read_source(session.root.join(".texium/editor.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .unwrap_or_default();
    let indexed = session.tree.lock().map_err(error)?.files.clone();
    let main = prefs["mainFile"]
        .as_str()
        .filter(|name| {
            !name.contains('/')
                && name.ends_with(".tex")
                && indexed.iter().any(|file| file == name)
                && fs::symlink_metadata(session.root.join(name)).is_ok_and(|m| m.is_file())
        })
        .unwrap_or(DEFAULT_SOURCE)
        .to_owned();
    Ok(Compile {
        main,
        options: CompileOptions {
            draft: prefs["compileMode"] == "draft",
            continue_on_error: prefs["stopOnError"] == false,
        },
    })
}

async fn project(Extension(session): Extension<Arc<Session>>) -> Result<String, Failure> {
    let dir = session.root.canonicalize().map_err(error)?;
    let main = compile_settings(&session)?.main;
    let tree = session.tree.lock().map_err(error)?;
    Ok(serde_json::json!({
        "name": projects::display_name(&dir).unwrap_or_else(||dir.file_name().unwrap_or_default().to_string_lossy().into_owned()),
        "files": tree.files, "folders":tree.folders,"assets":tree.assets,"generation":tree.generation,
        "version": env!("CARGO_PKG_VERSION"),
        "engine": Build::from_project(&session.root.join(&main), None).ok().map(|job| job.engine().executable()),
        "main": main,
        "runtime": dir.join("Texium.runtime.lock").is_file(),
        "locked": dir.join("Texium.lock").is_file(),
        "preferences": read_source(session.root.join(".texium/editor.json")).ok()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok()),
    })
    .to_string())
}

async fn preferences(
    Extension(session): Extension<Arc<Session>>,
    body: String,
) -> Result<StatusCode, Failure> {
    if body.len() > 4096
        || !serde_json::from_str::<serde_json::Value>(&body).is_ok_and(|v| v.is_object())
    {
        return Err((StatusCode::BAD_REQUEST, "Invalid editor preferences".into()));
    }
    let dir = &session.root.join(".texium");
    fs::create_dir_all(dir).map_err(error)?;
    if !fs::symlink_metadata(dir).map_err(error)?.is_dir() {
        return Err((StatusCode::FORBIDDEN, "Invalid settings directory".into()));
    }
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(error)?;
    file.write_all(body.as_bytes()).map_err(error)?;
    file.persist(dir.join("editor.json")).map_err(error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn report(
    Extension(session): Extension<Arc<Session>>,
    axum::extract::Path(id): axum::extract::Path<u64>,
) -> Result<String, StatusCode> {
    let latest = session
        .report
        .lock()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if id == 0 || id != latest.0 {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(latest.1.clone())
}

fn selected(session: &Session, headers: &HeaderMap) -> Result<String, Failure> {
    let tree = session.tree.lock().map_err(error)?;
    tree.check(headers)?;
    let Some(value) = headers.get("x-texium-file") else {
        return Ok(DEFAULT_SOURCE.to_owned());
    };
    value
        .to_str()
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .and_then(|i| tree.files.get(i))
        .cloned()
        .ok_or((StatusCode::NOT_FOUND, "Unknown file".into()))
}

fn read_source(path: impl AsRef<Path>) -> io::Result<String> {
    let path = path.as_ref();
    for parent in path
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
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, Failure> {
    let text = read_source(session.root.join(selected(&session, &headers)?)).map_err(error)?;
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
        session.tree.lock().map_err(error)?.check(&headers)?;
        let current = read_source(session.root.join(&path)).map_err(error)?;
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
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
    body: String,
) -> Result<impl IntoResponse, Failure> {
    let path = selected(&session, &headers)?;
    change(session.clone(), headers, path.clone(), move |current| {
        let meta = fs::metadata(session.root.join(&path)).map_err(error)?;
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
        if text == current {
            return Ok(([(header::ETAG, revision(&text))], "Saved"));
        }
        let mut temp = tempfile::NamedTempFile::new_in(session.root.join(&path).parent().unwrap())
            .map_err(error)?;
        temp.write_all(text.as_bytes()).map_err(error)?;
        temp.as_file()
            .set_permissions(meta.permissions())
            .map_err(error)?;
        temp.as_file().sync_all().map_err(error)?;
        history::replace(&session.root, &path, &current, temp)
            .map_err(|err| error(format!("Could not save {path} with version history: {err}")))?;
        *session.preview.lock().map_err(error)? = None;
        Ok(([(header::ETAG, revision(&text))], "Saved"))
    })
    .await
}

// The handler owns the registration. If the browser disconnects, signal the
// blocking worker, which retains the writer lock until the process is reaped.
struct ActiveBuild(Arc<Session>);

impl Drop for ActiveBuild {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.active.lock() {
            if let Some((_, flag)) = active.take() {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}

async fn cancel_build(
    Extension(session): Extension<Arc<Session>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<StatusCode, Failure> {
    let active = session.active.lock().map_err(error)?;
    if let Some((current, flag)) = active.as_ref() {
        if *current == id {
            flag.store(true, Ordering::Relaxed);
            return Ok(StatusCode::ACCEPTED);
        }
    }
    Err((StatusCode::NOT_FOUND, "Build is no longer active.".into()))
}

async fn build(
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
    engine: String,
) -> Result<impl IntoResponse, Failure> {
    let id = headers
        .get("x-texium-build")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = session.active.lock().map_err(error)?;
        if active.is_some() {
            return Err((StatusCode::CONFLICT, "A build is in progress.".into()));
        }
        *active = Some((id.to_owned(), cancel.clone()));
    }
    let _registration = ActiveBuild(session.clone());
    change(
        session.clone(),
        headers,
        DEFAULT_SOURCE.to_owned(),
        move |_| {
            let engine = if engine.is_empty() {
                None
            } else {
                Some(
                    engine
                        .parse()
                        .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?,
                )
            };
            let settings = compile_settings(&session)?;
            let job = Build::from_project(&session.root.join(&settings.main), engine)
                .map_err(error)?
                .with_options(settings.options);
            let start = std::time::Instant::now();
            let started = std::time::SystemTime::now();
            *session.preview.lock().map_err(error)? = None;
            let outcome = job.run_cancellable(&cancel);
            if matches!(outcome, Err(BuildError::Cancelled)) {
                return Ok((
                    StatusCode::CONFLICT,
                    [("x-texium-cancelled", "1")],
                    "Build cancelled.",
                )
                    .into_response());
            }
            let millis = start.elapsed().as_millis();
            let path = job.pdf().with_extension("log");
            let mut bytes = Vec::new();
            if let Ok(file) = fs::File::open(path) {
                use std::io::Read;
                file.take(LIMIT as u64)
                    .read_to_end(&mut bytes)
                    .map_err(error)?;
            }
            let log = String::from_utf8_lossy(&bytes);
            // With "stop on first error" off, show the PDF that TeX still produced.
            let partial = settings.options.continue_on_error
                && matches!(outcome, Err(BuildError::Failed(_)))
                && fs::metadata(job.pdf())
                    .and_then(|m| m.modified())
                    .is_ok_and(|time| time >= started);
            let mut response = if let (Err(e), false) = (outcome, partial) {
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
                (StatusCode::UNPROCESSABLE_ENTITY, format!("{e}\n{detail}")).into_response()
            } else {
                let pdf = fs::read(job.pdf()).map_err(error)?;
                ([(header::CONTENT_TYPE, "application/pdf")], pdf).into_response()
            };
            let mut latest = session.report.lock().map_err(error)?;
            latest.0 += 1;
            if response.status().is_success() {
                *session.preview.lock().map_err(error)? = Some((latest.0, job.pdf().to_owned()));
            }
            latest.1 = serde_json::json!({
                "log": log, "engine": job.engine().executable(), "ms": millis,
                "truncated": bytes.len() == LIMIT
            })
            .to_string();
            response
                .headers_mut()
                .insert("x-texium-report", latest.0.into());
            if partial {
                response
                    .headers_mut()
                    .insert("x-texium-partial", "1".parse().unwrap());
            }
            Ok(response)
        },
    )
    .await
}
