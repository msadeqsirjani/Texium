//! Compile the project for the editor, cancel builds and report their logs.
use super::{change, error, read_source, Failure, Session, Signed, LIMIT};
use axum::{
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Extension,
};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::{collections::VecDeque, fs, sync::Mutex, time::Duration};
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

/// Recent reports are addressed by the build's response ID. A collaborator
/// can finish another build before the first editor asks for its report.
/// Bound both the number of reports and their combined serialized size.
#[derive(Default)]
pub(super) struct Reports {
    next: u64,
    entries: VecDeque<(u64, String)>,
    bytes: usize,
}

impl Reports {
    fn insert(&mut self, report: String) -> u64 {
        self.next += 1;
        self.bytes += report.len();
        self.entries.push_front((self.next, report));
        while self.entries.len() > 10 || (self.entries.len() > 1 && self.bytes > 8 * 1024 * 1024) {
            if let Some((_, expired)) = self.entries.pop_back() {
                self.bytes -= expired.len();
            }
        }
        self.next
    }

    fn get(&self, id: u64) -> Option<&str> {
        self.entries
            .iter()
            .find(|(number, _)| *number == id)
            .map(|(_, report)| report.as_str())
    }
}

pub(super) async fn report(
    Extension(session): Extension<Arc<Session>>,
    axum::extract::Path(id): axum::extract::Path<u64>,
) -> Result<String, StatusCode> {
    session
        .report
        .lock()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .get(id)
        .map(str::to_owned)
        .ok_or(StatusCode::NOT_FOUND)
}

/// The filename in a TeX file:line:message diagnostic. Drive-letter colons
/// and colons in the message are permitted, and only known source extensions
/// can introduce a project location.
fn reported_source(line: &str) -> Option<&str> {
    for (at, _) in line.match_indices(':') {
        let path = line[..at].trim();
        if !super::files::source(path) {
            continue;
        }
        if line[at + 1..]
            .split_once(':')
            .is_some_and(|(number, _)| number.trim().parse::<usize>().is_ok_and(|n| n > 0))
        {
            return Some(path);
        }
    }
    None
}

/// Map only indexed files inside this project to clickable diagnostic paths.
/// Preserve the raw TeX log, including system files and absolute paths, for
/// display and download. Resolving on the server avoids guessing by basename.
fn source_paths(
    root: &std::path::Path,
    files: &[String],
    log: &str,
) -> std::collections::BTreeMap<String, String> {
    let mut sources = std::collections::BTreeMap::new();
    let Ok(root) = root.canonicalize() else {
        return sources;
    };
    let mut seen = std::collections::HashSet::new();
    for line in log.lines() {
        let Some(path) = reported_source(line).map(|path| path.replace('\\', "/")) else {
            continue;
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        let Ok(actual) = root.join(&path).canonicalize() else {
            continue;
        };
        let Ok(relative) = actual.strip_prefix(&root) else {
            continue;
        };
        let name = relative.to_string_lossy().replace('\\', "/");
        if files.contains(&name) {
            sources.insert(path, name);
        }
    }
    sources
}

/// Keep a bounded set of recent jobs for status requests. The active job stays
/// registered until its worker has shut down, even if its HTTP client leaves.
#[derive(Default)]
pub(super) struct Jobs {
    active: Option<Arc<Job>>,
    recent: VecDeque<Arc<Job>>,
}

impl Jobs {
    pub(super) fn is_active(&self) -> bool {
        self.active.is_some()
    }

    pub(super) fn cancel(&self) {
        if let Some(job) = &self.active {
            job.cancel();
        }
    }

    pub(super) fn cancel_for(&self, user: i64) {
        if let Some(job) = self.active.as_ref().filter(|job| job.starter == Some(user)) {
            job.cancel();
        }
    }

    fn find(&self, id: &str) -> Option<&Arc<Job>> {
        self.active
            .iter()
            .chain(self.recent.iter())
            .find(|job| job.id == id)
    }
}

#[derive(Clone, Copy)]
enum Phase {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
}
impl Phase {
    fn name(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
}

struct Job {
    id: String,
    starter: Option<i64>,
    stop: AtomicBool,
    cancelled: tokio::sync::Notify,
    status: Mutex<(Phase, Option<u64>)>,
}

impl Job {
    fn cancel(&self) {
        self.stop.store(true, Ordering::Release);
        self.cancelled.notify_one();
    }
    fn stopping(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }
}

/// Only the worker owns a registration. Dropping it after an unexpected error
/// or panic publishes failure and releases the project for the next build.
struct Registration {
    session: Arc<Session>,
    job: Arc<Job>,
    outcome: (Phase, Option<u64>),
}

impl Drop for Registration {
    fn drop(&mut self) {
        let mut jobs = self
            .session
            .builds
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *self.job.status.lock().unwrap_or_else(|e| e.into_inner()) = self.outcome;
        jobs.active = None;
        jobs.recent.push_front(self.job.clone());
        jobs.recent.truncate(32);
    }
}

// A disconnected HTTP request asks the worker to stop. The worker retains
// its registration and semaphore permit until the compiler has been reaped.
struct CancelOnDrop(Option<Arc<Job>>);
impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        if let Some(job) = &self.0 {
            job.cancel();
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

pub(super) async fn job_status(
    Extension(session): Extension<Arc<Session>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<String, Failure> {
    let jobs = session.builds.lock().map_err(error)?;
    let job = jobs
        .find(&id)
        .ok_or((StatusCode::NOT_FOUND, "Build not found.".into()))?;
    let (phase, report) = *job.status.lock().map_err(error)?;
    Ok(
        serde_json::json!({"id":job.id,"state":phase.name(),"report":report,
        "cancelRequested":matches!(phase, Phase::Queued | Phase::Running) && job.stopping()})
        .to_string(),
    )
}

pub(super) async fn cancel_build(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<StatusCode, Failure> {
    let jobs = session.builds.lock().map_err(error)?;
    if let Some(job) = jobs.active.as_ref().filter(|job| job.id == id) {
        if let (Some(Extension(author)), Some(starter)) = (&signed, job.starter) {
            if author.id != starter {
                return Err((
                    StatusCode::FORBIDDEN,
                    "Only the person who started this compile can stop it.".into(),
                ));
            }
        }
        job.cancel();
        return Ok(StatusCode::ACCEPTED);
    }
    Err((StatusCode::NOT_FOUND, "Build is no longer active.".into()))
}

fn cancelled() -> Response {
    (
        StatusCode::CONFLICT,
        [("x-texium-cancelled", "1")],
        "Build cancelled.",
    )
        .into_response()
}

pub(super) async fn build(
    Extension(session): Extension<Arc<Session>>,
    signed: Signed,
    limits: Option<Extension<Limits>>,
    headers: HeaderMap,
    engine: String,
) -> Result<Response, Failure> {
    let id = match headers.get("x-texium-build") {
        Some(value) => value
            .to_str()
            .ok()
            .filter(|id| {
                !id.is_empty()
                    && id.len() <= 64
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            })
            .ok_or((StatusCode::BAD_REQUEST, "Invalid build identifier.".into()))?
            .to_owned(),
        None => {
            let mut bytes = [0u8; 16];
            getrandom::fill(&mut bytes).map_err(error)?;
            bytes.iter().map(|b| format!("{b:02x}")).collect()
        }
    };
    let job = Arc::new(Job {
        id,
        starter: signed.map(|Extension(author)| author.id),
        stop: AtomicBool::new(false),
        cancelled: tokio::sync::Notify::new(),
        status: Mutex::new((Phase::Queued, None)),
    });
    {
        let mut jobs = session.builds.lock().map_err(error)?;
        if super::stop::stopping() {
            return Err(busy());
        }
        if jobs.is_active() {
            return Err((StatusCode::CONFLICT, "A build is in progress.".into()));
        }
        jobs.recent.retain(|previous| previous.id != job.id);
        jobs.active = Some(job.clone());
    }
    let id = job.id.clone();
    let mut connection = CancelOnDrop(Some(job.clone()));
    let mut registration = Registration {
        session: session.clone(),
        job: job.clone(),
        outcome: (Phase::Failed, None),
    };
    let worker = tokio::spawn(async move {
        let response = run(
            session,
            &job,
            limits.map(|Extension(limits)| limits),
            headers,
            engine,
        )
        .await;
        if let Ok(response) = &response {
            let phase = if response.headers().contains_key("x-texium-cancelled") {
                Phase::Cancelled
            } else if response.status().is_success() {
                Phase::Completed
            } else {
                Phase::Failed
            };
            let report = response
                .headers()
                .get("x-texium-report")
                .and_then(|v| v.to_str().ok()?.parse().ok());
            registration.outcome = (phase, report);
        }
        drop(registration);
        response
    });
    let result = worker.await.map_err(error)?;
    connection.0 = None;
    let mut response = match result {
        Ok(response) => response,
        Err(failure) => failure.into_response(),
    };
    response
        .headers_mut()
        .insert("x-texium-build", id.parse().map_err(error)?);
    Ok(response)
}

/// Access only regular artifacts inside the selected engine's build folder.
fn artifact(session: &Session, build: &Build, extension: &str) -> Option<std::path::PathBuf> {
    let directory = super::output::engine_dir(session, build.engine().executable())?;
    let path = directory
        .join(build.pdf().file_name()?)
        .with_extension(extension);
    fs::symlink_metadata(&path)
        .is_ok_and(|meta| meta.is_file())
        .then_some(path)
}

/// A crashed or stopped compiler may leave a truncated new PDF behind. Keep
/// previous output if it was untouched, and keep the log for diagnostics.
fn discard_incomplete(
    session: &Session,
    build: &Build,
    started: std::time::SystemTime,
) -> Result<(), Failure> {
    if let Some(path) = artifact(session, build, "pdf") {
        if fs::metadata(&path)
            .and_then(|meta| meta.modified())
            .is_ok_and(|time| time >= started)
        {
            fs::remove_file(path).map_err(error)?;
        }
    }
    Ok(())
}

async fn run(
    session: Arc<Session>,
    job: &Arc<Job>,
    limits: Option<Limits>,
    headers: HeaderMap,
    engine: String,
) -> Result<Response, Failure> {
    let mut slot = None;
    let mut sandbox = None;
    let seconds = limits.as_ref().map(|limits| limits.seconds);
    if let Some(limits) = limits {
        sandbox = limits.sandbox;
        // Cancelling a queued job must return immediately, without waiting for
        // the jobs ahead of it or starting a compiler later.
        if job.stopping() {
            return Ok(cancelled());
        }
        slot = Some(tokio::select! {
            biased;
            _ = job.cancelled.notified() => return Ok(cancelled()),
            acquired = tokio::time::timeout(Duration::from_secs(limits.seconds), limits.slots.acquire_owned()) => {
                acquired.map_err(|_| busy())?.map_err(|_| busy())?
            }
        });
    }
    if job.stopping() {
        return Ok(cancelled());
    }
    let deadline =
        seconds.map(|seconds| tokio::time::Instant::now() + Duration::from_secs(seconds));
    *job.status.lock().map_err(error)? = (Phase::Running, None);
    // Hold the writer only to write live edits and read the settings. Saves go
    // on while TeX runs; each one replaces a file whole, so TeX never reads half.
    let building = session.clone();
    let (build, settings) = change(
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
    if job.stopping() {
        return Ok(cancelled());
    }
    let job = job.clone();
    let timer_job = job.clone();
    let mut worker = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let session = building;
        let start = std::time::Instant::now();
        let started = std::time::SystemTime::now();
        let outcome = build.run_cancellable(&job.stop);
        if matches!(outcome, Err(BuildError::Cancelled)) {
            discard_incomplete(&session, &build, started)?;
            return Ok(cancelled());
        }
        let millis = start.elapsed().as_millis();
        let mut bytes = Vec::new();
        if let Some(file) =
            artifact(&session, &build, "log").and_then(|path| fs::File::open(path).ok())
        {
            use std::io::Read;
            file.take(LIMIT as u64)
                .read_to_end(&mut bytes)
                .map_err(error)?;
        }
        let log = String::from_utf8_lossy(&bytes);
        // With "stop on first error" off, show the PDF that TeX still produced.
        let partial = settings.options.continue_on_error
            && matches!(outcome, Err(BuildError::Failed(status)) if status.code().is_some())
            && artifact(&session, &build, "pdf").is_some_and(|path| {
                fs::metadata(path)
                    .and_then(|m| m.modified())
                    .is_ok_and(|time| time >= started)
            });
        let mut response = if let (Err(e), false) = (outcome, partial) {
            discard_incomplete(&session, &build, started)?;
            let detail = log
                .lines()
                .find(|line| reported_source(line).is_some())
                .or_else(|| log.lines().find(|line| line.starts_with('!')))
                .unwrap_or("");
            (StatusCode::UNPROCESSABLE_ENTITY, format!("{e}\n{detail}")).into_response()
        } else {
            let path = artifact(&session, &build, "pdf").ok_or((
                StatusCode::UNPROCESSABLE_ENTITY,
                "Build did not produce a regular PDF artifact.".into(),
            ))?;
            let pdf = fs::read(path).map_err(error)?;
            ([(header::CONTENT_TYPE, "application/pdf")], pdf).into_response()
        };
        let files = session.tree.lock().map_err(error)?.files.clone();
        let paths = source_paths(&session.root, &files, &log);
        let report = serde_json::json!({
            "log": log, "engine": build.engine().executable(), "ms": millis,
            "truncated": bytes.len() == LIMIT, "sourcePaths": paths
        })
        .to_string();
        let id = session.report.lock().map_err(error)?.insert(report);
        if response.status().is_success() {
            *session.preview.lock().map_err(error)? = Some((id, build.pdf().to_owned()));
        }
        response.headers_mut().insert("x-texium-report", id.into());
        if partial {
            response
                .headers_mut()
                .insert("x-texium-partial", "1".parse().unwrap());
        }
        Ok(response)
    });
    if let Some(deadline) = deadline {
        tokio::select! {
            biased;
            result = &mut worker => result.map_err(error)?,
            _ = tokio::time::sleep_until(deadline) => {
                timer_job.cancel();
                let response = worker.await.map_err(error)??;
                if response.headers().contains_key("x-texium-cancelled") {
                    Err((StatusCode::UNPROCESSABLE_ENTITY, "Timed out. Your project took too long to compile. Look for loops or very large images.".into()))
                } else {
                    Ok(response)
                }
            }
        }
    } else {
        worker.await.map_err(error)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostic_paths_are_resolved_to_indexed_project_files() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("project");
        fs::create_dir_all(project.join("chapters")).unwrap();
        fs::write(project.join("duplicate.tex"), "root").unwrap();
        fs::write(project.join("chapters/duplicate.tex"), "nested").unwrap();
        let external = temp.path().join("duplicate.tex");
        fs::write(&external, "external").unwrap();
        let absolute = project
            .join("chapters/duplicate.tex")
            .canonicalize()
            .unwrap();
        let log = format!("./chapters/duplicate.tex:2: Undefined control sequence.\n./duplicate.tex:1: root error\n{}:3: nested absolute\n{}:4: external error\n../duplicate.tex:5: external relative\nmissing.tex:6: missing\n", absolute.display(), external.display());
        let paths = source_paths(
            &project,
            &["duplicate.tex".into(), "chapters/duplicate.tex".into()],
            &log,
        );
        assert_eq!(paths.len(), 3);
        assert_eq!(paths["./chapters/duplicate.tex"], "chapters/duplicate.tex");
        assert_eq!(paths["./duplicate.tex"], "duplicate.tex");
        assert_eq!(
            paths[&absolute.to_string_lossy().replace('\\', "/")],
            "chapters/duplicate.tex"
        );
        assert_eq!(
            reported_source(r"C:\papers\main.tex:21: error: detail"),
            Some(r"C:\papers\main.tex")
        );
    }

    #[test]
    fn report_history_is_addressable_and_bounded() {
        let mut reports = Reports::default();
        for number in 1..=11 {
            assert_eq!(reports.insert(format!("log {number}")), number);
        }
        assert!(reports.get(1).is_none());
        assert_eq!(reports.get(2), Some("log 2"));
        assert_eq!(reports.get(11), Some("log 11"));
        let large = "x".repeat(5 * 1024 * 1024);
        reports.insert(large.clone());
        let latest = reports.insert(large);
        assert_eq!(reports.entries.len(), 1);
        assert!(reports.get(latest).is_some());
    }
}
