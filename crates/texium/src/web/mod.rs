//! Single-user editor for a trusted local project. Never expose a directory route.
mod assets;
mod auth;
mod changes;
mod comments;
mod compile;
mod documents;
mod files;
mod git;
mod history;
mod live;
mod output;
mod policy;
mod projects;
pub mod server;
mod stop;
mod sync;
mod tools;

use axum::{
    extract::DefaultBodyLimit,
    http::{header, HeaderMap, StatusCode},
    middleware,
    routing::{get, post},
    Extension, Router,
};
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::Path;
use std::sync::{Arc, Mutex, RwLock};
use texium_core::DEFAULT_SOURCE;

const LIMIT: usize = 2 * 1024 * 1024;
type Failure = (StatusCode, String);

/// The signed-in person behind a change on a server. Local sessions have none,
/// so their changes keep the names that the editor writes.
#[derive(Clone, Debug)]
struct Author {
    id: i64,
    name: String,
    role: policy::Role,
}
type Signed = Option<Extension<Author>>;

struct Session {
    /// The project name a server keeps in its database. Local projects read theirs from disk.
    title: Mutex<Option<String>>,
    tree: Mutex<files::Tree>,
    root: std::path::PathBuf,
    writer: Mutex<()>,
    /// Git can change the working tree outside the live document protocol.
    git_operation: RwLock<()>,
    comment_writer: Mutex<()>,
    builds: Mutex<compile::Jobs>,
    report: Mutex<compile::Reports>,
    preview: Mutex<Option<(u64, std::path::PathBuf)>>,
    /// Files that people edit live, by path.
    live: live::Documents,
    epochs: std::sync::atomic::AtomicU64,
    /// Changes that every open editor of the project should see.
    events: live::Events,
    presence: live::Presence,
}

impl Session {
    fn open(root: std::path::PathBuf) -> Result<Self, Failure> {
        read_source(root.join(DEFAULT_SOURCE)).map_err(error)?;
        let tree = files::Tree::scan(&root, 0).map_err(error)?;
        for path in &tree.files {
            live::recovery::recover(&root, path)?;
        }
        Ok(Self {
            title: Mutex::default(),
            tree: Mutex::new(tree),
            root,
            writer: Mutex::new(()),
            git_operation: RwLock::new(()),
            comment_writer: Mutex::new(()),
            builds: Mutex::default(),
            report: Mutex::default(),
            preview: Mutex::default(),
            live: Mutex::default(),
            epochs: live::first_epoch(),
            events: live::Events::default(),
            presence: live::Presence::default(),
        })
    }
    fn title(&self) -> Option<String> {
        let title = self.title.lock().unwrap_or_else(|e| e.into_inner());
        title.clone().or_else(|| projects::display_name(&self.root))
    }
}

/// Routes that act on one open project, in a local session and on a server.
/// The guard of each opens the project and checks the rights of the visitor.
fn project_routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    use axum::routing::put;
    Router::new()
        .route("/api/document/{format}", get(tools::document))
        .route("/api/comments", get(comments::list).put(comments::save))
        .route("/api/changes", get(changes::list).put(changes::save))
        .route("/api/review", get(projects::review))
        .route("/api/archive", get(projects::export))
        .route("/api/history", get(history::list))
        .route("/api/history/project", get(history::project))
        .route("/api/history/{id}", get(history::snapshot))
        .route("/api/history/labels", get(history::labels))
        .route("/api/history/{id}/label", put(history::set_label))
        .route("/api/figures", get(files::figures))
        .route("/api/figure/{index}", get(files::figure))
        .route("/api/source", get(documents::source).put(documents::save))
        .route("/api/live/document", get(live::document))
        .route("/api/live/push", post(live::push))
        .route("/api/live/suggestion", post(live::resolve_suggestion))
        .route("/api/live/poll", post(live::poll))
        .route("/api/live/cursor", post(live::cursor))
        .route("/api/live/leave", post(live::leave))
        .route("/api/live/write", post(live::write_now))
        .route(
            "/api/files/{*path}",
            put(files::update)
                .post(files::update)
                .patch(files::update)
                .delete(files::update),
        )
        .route("/api/output", get(output::list).delete(output::clear))
        .route("/api/output/{engine}/{name}", get(output::download))
        .route("/api/build", post(compile::build))
        .route(
            "/api/build/{id}",
            get(compile::job_status).delete(compile::cancel_build),
        )
        .route("/api/report/{id}", get(compile::report))
        .route("/api/sync/{id}/view/{line}", get(sync::view))
        .route("/api/sync/{id}/edit/{page}/{x}/{y}", get(sync::edit))
        .layer(DefaultBodyLimit::max(LIMIT))
}

pub fn serve() -> io::Result<()> {
    let library = Arc::new(projects::Library::discover()?);
    let mut key = [0; 32];
    getrandom::fill(&mut key).map_err(|e| io::Error::other(e.to_string()))?;
    let token = format!("{:x}", Sha256::digest(key));
    tokio::runtime::Runtime::new()?.block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let host = listener.local_addr()?.to_string();
        let auth = Arc::new(auth::Auth {
            host: host.clone(),
            authorization: format!("Bearer {token}"),
            library: library.clone(),
        });
        let app = Router::new()
            .route("/", get(assets::index))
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
            .route("/api/project", get(documents::project))
            .route("/api/git", get(git::info).post(git::operation))
            .route("/{asset}", get(assets::asset))
            .merge(project_routes())
            .route(
                "/api/preferences",
                axum::routing::put(documents::preferences),
            )
            .layer(DefaultBodyLimit::max(LIMIT))
            .layer(middleware::from_fn_with_state(auth, auth::guard))
            .with_state(library.clone());
        println!("Open http://{host}/#{token}");
        println!("Trusted local project only. Keep this URL private. Press Ctrl+C to stop.");
        let serve = async move { axum::serve(listener, app).await };
        stop::run(serve, move || library.sessions()).await
    })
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
        // A build from a live editor sends "*": its edits are on the server,
        // which writes them before it compiles.
        let live = path == DEFAULT_SOURCE && headers.get("x-texium-build").is_some();
        if headers
            .get(header::IF_MATCH)
            .is_none_or(|tag| !(live && tag == "*") && tag != revision(&current).as_str())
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
