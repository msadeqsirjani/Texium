//! `texium server`: accounts for several people. Projects and sharing follow the
//! plan in docs/accounts-and-sharing.md; until then no project route exists here.
mod accounts;
mod db;
mod http;
mod limits;

use super::{assets, Failure};
use accounts::Purpose;
use axum::{
    extract::DefaultBodyLimit,
    middleware,
    routing::{get, post, put},
    Router,
};
use rusqlite::Connection;
use std::{
    io,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Debug, Eq, PartialEq)]
pub enum Command {
    Start {
        data: PathBuf,
        listen: SocketAddr,
        url: Option<String>,
        trust_users: bool,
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
}

struct Server {
    database: Mutex<Connection>,
    hashing: Mutex<()>,
    limits: limits::Limits,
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
    if !trust {
        return Err("LaTeX documents can read files on this machine, and Texium has no sandbox yet. Pass --trust-users if you trust everyone who will have an account".into());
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
        } => {
            let url = url
                .as_deref()
                .map(parse_url)
                .transpose()
                .map_err(io::Error::other)?;
            check_exposure(&listen, url.as_ref(), trust_users).map_err(io::Error::other)?;
            start(&data, listen, url.map(|(origin, _)| origin))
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
            // Someone who never chose a password still needs to activate the account.
            let (purpose, time) = match hash {
                Some(_) => (Purpose::Reset, "1 hour"),
                None => (Purpose::Activate, "7 days"),
            };
            let token =
                accounts::create_link(&db, Some(user.id), purpose, now()).map_err(failure)?;
            println!("Send this link to {email}. It works once, for {time}:");
            println!("{origin}/{}#{token}", purpose.name());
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

fn router(server: Arc<Server>) -> Router {
    let page = get(http::page);
    Router::new()
        .route("/", get(http::home))
        .route("/login", page.clone())
        .route("/setup", page.clone())
        .route("/activate", page.clone())
        .route("/reset", page.clone())
        .route("/account", page)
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
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(middleware::from_fn_with_state(server.clone(), http::guard))
        .with_state(server)
}

fn start(data: &std::path::Path, listen: SocketAddr, url: Option<String>) -> io::Result<()> {
    let database = db::open(data, true)?;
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
        println!("Server data: {}. Press Ctrl+C to stop.", data.display());
        let server = Arc::new(Server {
            database: Mutex::new(database),
            hashing: Mutex::default(),
            limits: limits::Limits::default(),
            origin,
        });
        let app = router(server).into_make_service_with_connect_info::<SocketAddr>();
        axum::serve(listener, app).await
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
            check_exposure(listen, url.as_ref(), trust).is_ok()
        };
        assert!(check(&local, None, false));
        assert!(check(&local, Some("http://localhost:8040"), false));
        assert!(!check(&open, None, true));
        assert!(!check(&local, Some("http://tex.example.org"), true));
        assert!(!check(&local, Some("https://tex.example.org"), false));
        assert!(check(&local, Some("https://tex.example.org"), true));
        assert!(check(&open, Some("https://tex.example.org"), true));
    }
}
