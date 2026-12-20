//! Compile the project for the editor, cancel builds and report their logs.
use super::{change, error, read_source, Failure, Session, Signed, LIMIT};
use axum::{
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Extension,
};
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use texium_core::{Build, BuildError, CompileOptions, DEFAULT_SOURCE};

/// Compile choices that the editor saves in `.texium/editor.json`.
pub(super) struct Compile {
    pub main: String,
    pub options: CompileOptions,
}

/// Fall back to main.tex unless the saved main document is an indexed top-level source.
pub(super) fn compile_settings(session: &Session) -> Result<Compile, Failure> {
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

pub(super) async fn report(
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

// The handler owns the registration. If the browser disconnects, signal the
// blocking worker, which retains the writer lock until the process is reaped.
struct ActiveBuild(Arc<Session>);

impl Drop for ActiveBuild {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.active.lock() {
            if let Some((_, flag, _)) = active.take() {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}

fn busy() -> Failure {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        "The server is busy compiling other projects. Try again in a moment.".into(),
    )
}

/// How a server shares its machine between projects. Local sessions have no limits.
#[derive(Clone)]
pub(super) struct Limits {
    /// Builds that may run at once. Others wait for a free slot.
    pub(super) slots: Arc<tokio::sync::Semaphore>,
    /// A build that runs longer is stopped.
    pub(super) seconds: u64,
    /// Where TeX runs, when the machine has a sandbox.
    pub(super) sandbox: Option<texium_core::Sandbox>,
}

pub(super) async fn cancel_build(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<StatusCode, Failure> {
    let active = session.active.lock().map_err(error)?;
    if let Some((current, flag, starter)) = active.as_ref() {
        if *current == id {
            if let (Some(Extension(author)), Some(starter)) = (&signed, starter) {
                if author.id != *starter {
                    return Err((
                        StatusCode::FORBIDDEN,
                        "Only the person who started this compile can stop it.".into(),
                    ));
                }
            }
            flag.store(true, Ordering::Relaxed);
            return Ok(StatusCode::ACCEPTED);
        }
    }
    Err((StatusCode::NOT_FOUND, "Build is no longer active.".into()))
}

pub(super) async fn build(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    limits: Option<Extension<Limits>>,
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
        let starter = signed.map(|Extension(author)| author.id);
        *active = Some((id.to_owned(), cancel.clone(), starter));
    }
    let _registration = ActiveBuild(session.clone());
    // Wait for a free slot, then stop the build when its time is up.
    let timed_out = Arc::new(AtomicBool::new(false));
    let mut _slot = None;
    let mut sandbox = None;
    if let Some(Extension(limits)) = limits {
        sandbox = limits.sandbox.clone();
        let waiting = tokio::time::timeout(
            std::time::Duration::from_secs(limits.seconds),
            limits.slots.acquire_owned(),
        );
        _slot = Some(waiting.await.map_err(|_| busy())?.map_err(|_| busy())?);
        let (flag, timer) = (cancel.clone(), timed_out.clone());
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(limits.seconds)).await;
            timer.store(true, Ordering::Relaxed);
            flag.store(true, Ordering::Relaxed);
        });
    }
    // Hold the writer only to write live edits and read the settings. Saves go
    // on while TeX runs; each one replaces a file whole, so TeX never reads half.
    let building = session.clone();
    let (job, settings) = change(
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
            // Live edits reach the disk first, so the PDF shows them.
            super::live::write_all(&session)?;
            let settings = compile_settings(&session)?;
            let job = Build::from_project(&session.root.join(&settings.main), engine)
                .map_err(error)?
                .with_options(settings.options);
            let job = match sandbox {
                Some(sandbox) => job.with_sandbox(sandbox),
                None => job,
            };
            *session.preview.lock().map_err(error)? = None;
            Ok((job, settings))
        },
    )
    .await?;
    tokio::task::spawn_blocking(move || {
            let session = building;
            let start = std::time::Instant::now();
            let started = std::time::SystemTime::now();
            let outcome = job.run_cancellable(&cancel);
            if matches!(outcome, Err(BuildError::Cancelled)) && timed_out.load(Ordering::Relaxed) {
                return Err((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "Timed out. Your project took too long to compile. Look for loops or very large images.".into(),
                ));
            }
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
    })
    .await
    .map_err(error)?
}
