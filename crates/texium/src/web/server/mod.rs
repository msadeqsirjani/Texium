//! `texium server`: accounts and projects for several people in one place.
//! See docs/accounts-and-sharing.md for the plan.
mod accounts;
mod admin;
mod collaborators;
mod db;
mod emails;
mod github;
mod http;
mod library;
mod limits;
mod mail;
mod quota;
mod sharing;
mod signup;
mod store;

use super::{assets, compile, project_routes, projects::MAX_ARCHIVE, Failure, Session};

/// A build that takes longer than this stops, as on hosted editors.
const BUILD_SECONDS: u64 = 180;
/// Builds at once: one per processor, so a busy project cannot slow the others down.
fn build_slots() -> usize {
    std::thread::available_parallelism().map_or(2, |n| n.get())
}
use accounts::Purpose;
use axum::{
    extract::DefaultBodyLimit,
    middleware,
    routing::{delete, get, post, put},
    Router,
};
use rusqlite::Connection;
use std::{
    collections::{HashMap, HashSet},
    io,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use texium_core::Sandbox;

/// Where email goes. The password comes from TEXIUM_SMTP_PASSWORD, so it
/// appears in no command line and no file of the server.
#[derive(Debug, Eq, PartialEq)]
pub struct Mail {
    pub url: String,
    pub from: String,
    pub user: Option<String>,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Command {
    Start {
        data: PathBuf,
        listen: SocketAddr,
        url: Option<String>,
        trust_users: bool,
        /// Run builds in the machine's sandbox when it has one.
        sandbox: bool,
        build_slots: Option<usize>,
        build_timeout: Option<u64>,
        mail: Option<Mail>,
    },
    AddUser {
        data: PathBuf,
        email: String,
        name: Option<String>,
    },
    ResetPassword {
        data: PathBuf,
        email: String,
    },
    Import {
        data: PathBuf,
        path: PathBuf,
        owner: String,
    },
}

#[derive(Default)]
struct OpenProjects {
    sessions: HashMap<String, Arc<Session>>,
    deleting: HashSet<String>,
}

struct Server {
    database: Mutex<Connection>,
    hashing: Mutex<()>,
    limits: limits::Limits,
    data: PathBuf,
    /// Projects in use, by id.
    open: Mutex<OpenProjects>,
    /// Held while the server runs, so no second one uses the same data.
    _lock: std::fs::File,
    /// Where builds run. None runs them as the server's own user.
    sandbox: Option<Sandbox>,
    /// How to send email, when the server has an SMTP server.
    mail: Option<mail::Mailer>,
    /// Scheme and authority that browsers use, such as https://tex.example.org
    origin: String,
}

impl Server {
    fn secure(&self) -> bool {
        self.origin.starts_with("https://")
    }
    fn host(&self) -> &str {
        self.origin.split_once("://").map_or("", |(_, host)| host)
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs() as i64)
}

fn failure((_, message): Failure) -> io::Error {
    io::Error::other(message)
}

/// Check a public address and drop a trailing slash. Returns it with its host name.
fn parse_url(url: &str) -> Result<(String, String), String> {
    let invalid = || {
        format!(
            "invalid --url {url}: use an address without a path, such as https://tex.example.org"
        )
    };
    let url = url.strip_suffix('/').unwrap_or(url).to_ascii_lowercase();
    let (scheme, authority) = url.split_once("://").ok_or_else(invalid)?;
    if !matches!(scheme, "http" | "https")
        || authority.is_empty()
        || !authority
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b))
    {
        return Err(invalid());
    }
    // Browsers leave the default port out of the Host and Origin headers.
    let default = if scheme == "https" { ":443" } else { ":80" };
    let authority = authority.strip_suffix(default).unwrap_or(authority);
    let host = match authority.strip_prefix('[') {
        Some(rest) => rest.split_once(']').ok_or_else(invalid)?.0,
        None => authority.split(':').next().unwrap_or_default(),
    };
    if host.is_empty() {
        return Err(invalid());
    }
    Ok((format!("{scheme}://{authority}"), host.to_owned()))
}

/// Refuse settings that would expose sign-in over plain HTTP or run LaTeX for strangers.
fn check_exposure(
    listen: &SocketAddr,
    url: Option<&(String, String)>,
    trust: bool,
    sandboxed: bool,
) -> Result<(), String> {
    let remote = url.is_some_and(|(_, host)| {
        host != "localhost" && !host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
    });
    if listen.ip().is_loopback() && !remote {
        return Ok(());
    }
    if !url.is_some_and(|(origin, _)| origin.starts_with("https://")) {
        return Err(
            "other computers need an HTTPS address. Put a proxy in front and pass --url https://…"
                .into(),
        );
    }
    if !trust && !sandboxed {
        return Err("LaTeX documents can read files on this machine, and builds have no sandbox here. Install bubblewrap, or pass --trust-users if you trust everyone who will have an account".into());
    }
    Ok(())
}

pub fn run(command: Command) -> io::Result<()> {
    match command {
        Command::Start {
            data,
            listen,
            url,
            trust_users,
            sandbox,
            build_slots: slots,
            build_timeout,
            mail,
        } => {
            let mail = mail
                .map(|mail| {
                    let password = std::env::var("TEXIUM_SMTP_PASSWORD").ok();
                    mail::Mailer::new(&mail.url, mail.user, password, &mail.from)
                })
                .transpose()
                .map_err(io::Error::other)?;
            let url = url
                .as_deref()
                .map(parse_url)
                .transpose()
                .map_err(io::Error::other)?;
            // Builds must not read the files of the server's account either.
            let home = std::env::var_os("HOME").map(PathBuf::from);
            let sandbox = sandbox
                .then(|| Sandbox::detect(home.into_iter().collect()))
                .flatten();
            check_exposure(&listen, url.as_ref(), trust_users, sandbox.is_some())
                .map_err(io::Error::other)?;
            let limits = compile::Limits {
                slots: Arc::new(tokio::sync::Semaphore::new(
                    slots.unwrap_or_else(build_slots),
                )),
                seconds: build_timeout.unwrap_or(BUILD_SECONDS),
                sandbox,
            };
            start(&data, listen, url.map(|(origin, _)| origin), limits, mail)
        }
        Command::AddUser { data, email, name } => {
            let (db, origin) = existing(&data)?;
            let email = accounts::clean_email(&email).map_err(failure)?;
            let name =
                name.unwrap_or_else(|| email.split('@').next().unwrap_or_default().to_owned());
            let name = accounts::clean_name(&name).map_err(failure)?;
            let id = accounts::add_user(&db, &email, &name, now()).map_err(failure)?;
            let token =
                accounts::create_link(&db, Some(id), Purpose::Activate, now()).map_err(failure)?;
            println!("Added {email}. Send them this link. It works once, for 7 days:");
            println!("{origin}/activate#{token}");
            Ok(())
        }
        Command::ResetPassword { data, email } => {
            let (db, origin) = existing(&data)?;
            let email = accounts::clean_email(&email).map_err(failure)?;
            let (user, hash, _) = accounts::find(&db, &email)
                .map_err(failure)?
                .ok_or_else(|| io::Error::other(format!("{email} has no account.")))?;
            let (link, time) =
                admin::password_link(&db, &origin, user.id, hash.is_some()).map_err(failure)?;
            println!("Send this link to {email}. It works once, for {time}:");
            println!("{link}");
            Ok(())
        }
        Command::Import { data, path, owner } => {
            let (db, _) = existing(&data)?;
            let email = accounts::clean_email(&owner).map_err(failure)?;
            let (user, _, _) = accounts::find(&db, &email)
                .map_err(failure)?
                .ok_or_else(|| io::Error::other(format!("{email} has no account.")))?;
            for name in store::import(&data, &db, &user, &path, now()).map_err(failure)? {
                println!("Imported {name} for {email}");
            }
            quota::refresh_all(&data, &db).map_err(failure)?;
            Ok(())
        }
    }
}

fn existing(data: &std::path::Path) -> io::Result<(Connection, String)> {
    let db = db::open(data, false)?;
    let origin = accounts::get_meta(&db, "origin")
        .map_err(failure)?
        .ok_or_else(|| io::Error::other("Run texium server start once before adding users."))?;
    Ok((db, origin))
}

fn router(server: Arc<Server>, limits: compile::Limits) -> Router {
    let page = get(http::page);
    Router::new()
        .route("/", get(http::home))
        .route("/login", page.clone())
        .route("/setup", page.clone())
        .route("/activate", page.clone())
        .route("/reset", page.clone())
        .route("/account", page.clone())
        .route("/admin", page.clone())
        .route("/register", page.clone())
        .route("/confirm", page.clone())
        .route("/forgot", page.clone())
        .route("/invite", page.clone())
        .route("/join", page)
        .route("/{asset}", get(assets::asset))
        .route(
            "/api/session",
            get(http::session)
                .post(http::sign_in)
                .delete(http::sign_out),
        )
        .route("/api/setup", post(http::set_up))
        .route("/api/link", post(http::link))
        .route("/api/password", post(http::set_password))
        .route("/api/account", put(http::rename))
        .route("/api/account/password", put(http::change_password))
        .route(
            "/api/account/sessions",
            get(http::sessions).delete(http::end_sessions),
        )
        .route("/api/admin/users", get(admin::list).post(admin::add))
        .route(
            "/api/admin/users/{id}",
            put(admin::change).delete(admin::delete),
        )
        .route("/api/admin/users/{id}/link", post(admin::link))
        .route(
            "/api/admin/limits",
            get(admin::limits).put(admin::set_limits),
        )
        .route("/api/account/usage", get(http::usage))
        .route(
            "/api/admin/signup",
            get(signup::setting).put(signup::change),
        )
        .route("/api/admin/signup/link", post(signup::new_link))
        .route("/api/register", post(signup::sign_up))
        .route("/api/confirm", post(signup::confirm))
        .route("/api/account/confirmation", post(signup::resend))
        .route("/api/password/reset", post(signup::request_reset))
        .route("/api/projects", get(library::list).post(library::bundle))
        .route(
            "/api/projects/settings",
            get(library::settings).put(library::save_settings),
        )
        .route("/api/projects/theme", put(library::save_theme))
        .route(
            "/api/projects/{id}",
            put(library::update).delete(library::delete),
        )
        .route("/api/project", get(library::project))
        .route("/api/git", get(github::info).post(github::operation))
        .route("/api/preferences", put(library::preferences))
        .route("/api/sharing", get(collaborators::list))
        .route("/api/sharing/invites", post(collaborators::invite))
        .route("/api/sharing/invites/{id}", delete(collaborators::revoke))
        .route(
            "/api/sharing/invites/{id}/resend",
            post(collaborators::resend),
        )
        .route(
            "/api/sharing/members/{user}",
            put(collaborators::change_member).delete(collaborators::remove_member),
        )
        .route("/api/sharing/membership", delete(collaborators::leave))
        .route("/api/sharing/owner", post(collaborators::transfer))
        .route("/api/sharing/links", put(collaborators::links))
        .route("/api/invites", get(collaborators::pending))
        .route("/api/invites/{id}", post(collaborators::accept_pending))
        .route("/api/invite", post(collaborators::open_invite))
        .route("/api/join", post(collaborators::open_link))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .route(
            "/api/projects/{template}/{name}",
            post(library::create).layer(DefaultBodyLimit::max(MAX_ARCHIVE)),
        )
        .merge(project_routes())
        .layer(axum::Extension(limits))
        .layer(middleware::from_fn_with_state(server.clone(), http::guard))
        .with_state(server)
}

fn start(
    data: &std::path::Path,
    listen: SocketAddr,
    url: Option<String>,
    mut limits: compile::Limits,
    mail: Option<mail::Mailer>,
) -> io::Result<()> {
    let lock = db::lock(data)?;
    let database = db::open(data, true)?;
    // Builds change the working directory, so every path must be absolute.
    let data = data.canonicalize()?;
    limits.sandbox = limits.sandbox.map(|sandbox| sandbox.hide(&data));
    let sandbox = limits.sandbox.clone();
    // Files may have changed while the server was stopped, for example by a restore.
    store::resume_deletions(&data, &database).map_err(failure)?;
    quota::refresh_all(&data, &database).map_err(failure)?;
    tokio::runtime::Runtime::new()?.block_on(async {
        let listener = tokio::net::TcpListener::bind(listen).await?;
        let origin = match url {
            Some(url) => url,
            None => format!("http://{}", listener.local_addr()?),
        };
        // Commands that print links read the address from here.
        accounts::set_meta(&database, "origin", &origin).map_err(failure)?;
        if accounts::has_users(&database).map_err(failure)? {
            println!("Open {origin}/");
        } else {
            let token =
                accounts::create_link(&database, None, Purpose::Setup, now()).map_err(failure)?;
            println!("Create the administrator account. This link works once, for 24 hours:");
            println!("{origin}/setup#{token}");
        }
        match &sandbox {
            Some(sandbox) => println!(
                "Builds run in {}. They see only their own project.",
                sandbox.name()
            ),
            None => println!(
                "Builds run without a sandbox. They can read every file this account can read."
            ),
        }
        match &mail {
            Some(mail) => println!("Email goes through {}.", mail.describe()),
            None => println!("Email is off. Copy links from the pages and send them yourself."),
        }
        println!("Server data: {}. Press Ctrl+C to stop.", data.display());
        let server = Arc::new(Server {
            database: Mutex::new(database),
            hashing: Mutex::default(),
            limits: limits::Limits::default(),
            data,
            open: Mutex::default(),
            _lock: lock,
            sandbox,
            mail,
            origin,
        });
        let app =
            router(server.clone(), limits).into_make_service_with_connect_info::<SocketAddr>();
        let sessions = move || {
            let open = server.open.lock().unwrap_or_else(|e| e.into_inner());
            open.sessions.values().cloned().collect()
        };
        super::stop::run(async move { axum::serve(listener, app).await }, sessions).await
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_addresses() {
        let parsed = |url| parse_url(url).unwrap();
        assert_eq!(
            parsed("https://Tex.Example.org/"),
            ("https://tex.example.org".into(), "tex.example.org".into())
        );
        assert_eq!(parsed("https://a.org:443").0, "https://a.org");
        assert_eq!(parsed("http://[::1]:8040").1, "::1");
        for bad in [
            "tex.org",
            "ftp://a.org",
            "https://",
            "https://a.org/tex",
            "https://u@a.org",
            "http://:80",
        ] {
            assert!(parse_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn exposure_needs_https_and_trust() {
        let local = "127.0.0.1:8040".parse().unwrap();
        let open = "0.0.0.0:8040".parse().unwrap();
        let check = |listen: &SocketAddr, url: Option<&str>, trust| {
            let url = url.map(|url| parse_url(url).unwrap());
            check_exposure(listen, url.as_ref(), trust, false).is_ok()
        };
        assert!(check(&local, None, false));
        assert!(check(&local, Some("http://localhost:8040"), false));
        assert!(!check(&open, None, true));
        assert!(!check(&local, Some("http://tex.example.org"), true));
        assert!(!check(&local, Some("https://tex.example.org"), false));
        assert!(check(&local, Some("https://tex.example.org"), true));
        // A sandbox replaces trust, but not HTTPS.
        let url = parse_url("https://tex.example.org").unwrap();
        assert!(check_exposure(&open, Some(&url), false, true).is_ok());
        let plain = parse_url("http://tex.example.org").unwrap();
        assert!(check_exposure(&open, Some(&plain), false, true).is_err());
        assert!(check(&open, Some("https://tex.example.org"), true));
    }
}
