//! Let people create their own accounts. Closed by default. An administrator
//! opens it to everyone, or to those with a sign-up link. Texium sends no email,
//! so it cannot confirm an address: invites sent to the address of a person who
//! signed up themselves do not appear on their project list.
use super::super::{error, Failure};
use super::{
    accounts::{self, get_meta, new_token, record, set_meta, User},
    http::{fields, Guest},
    now, Server,
};
use axum::{
    extract::{ConnectInfo, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    Extension,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{net::SocketAddr, sync::Arc};

const MODE_KEY: &str = "sign-up";
const LINK_KEY: &str = "sign-up link";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Closed,
    /// Only with the sign-up link that an administrator shares.
    Link,
    Open,
}

impl Mode {
    fn name(self) -> &'static str {
        match self {
            Self::Closed => "closed",
            Self::Link => "link",
            Self::Open => "open",
        }
    }
    fn parse(name: &str) -> Option<Self> {
        [Self::Closed, Self::Link, Self::Open]
            .into_iter()
            .find(|mode| mode.name() == name)
    }
}

pub fn mode(db: &Connection) -> Result<Mode, Failure> {
    Ok(get_meta(db, MODE_KEY)?
        .and_then(|name| Mode::parse(&name))
        .unwrap_or(Mode::Closed))
}

/// The token of the sign-up link, made the first time it is needed.
fn link_token(db: &Connection) -> Result<String, Failure> {
    if let Some(token) = get_meta(db, LINK_KEY)? {
        return Ok(token);
    }
    let token = new_token()?;
    set_meta(db, LINK_KEY, &token)?;
    Ok(token)
}

/// Strangers may sign up only where builds run in a sandbox.
pub fn set_mode(db: &Connection, mode: Mode, sandboxed: bool, by: i64) -> Result<(), Failure> {
    if mode == Mode::Open && !sandboxed {
        return Err((
            StatusCode::CONFLICT,
            "Builds on this machine have no sandbox, so anyone who signs up could read its files. Install bubblewrap first, or share a sign-up link with people you trust.".into(),
        ));
    }
    set_meta(db, MODE_KEY, mode.name())?;
    record(db, Some(by), &format!("set sign-up {}", mode.name()), now())
}

fn closed() -> Failure {
    (
        StatusCode::FORBIDDEN,
        "Sign-up is closed. Ask an administrator for an account.".into(),
    )
}

/// May someone sign up with this token now?
fn allowed(db: &Connection, token: &str) -> Result<(), Failure> {
    match mode(db)? {
        Mode::Open => Ok(()),
        Mode::Link if !token.is_empty() && token == link_token(db)? => Ok(()),
        Mode::Link if !token.is_empty() => Err((
            StatusCode::GONE,
            "This sign-up link no longer works. Ask an administrator for a new one.".into(),
        )),
        _ => Err(closed()),
    }
}

/// Create an account whose email address nobody has confirmed.
pub fn register(
    db: &Connection,
    email: &str,
    name: &str,
    hash: &str,
    now: i64,
) -> Result<i64, Failure> {
    if accounts::find(db, email)?.is_some() {
        return Err((
            StatusCode::CONFLICT,
            "This email address is already associated with an account. Log in instead.".into(),
        ));
    }
    db.execute(
        "INSERT INTO users (email, name, password_hash, created_at, email_confirmed) VALUES (?1, ?2, ?3, ?4, 0)",
        params![email, name, hash, now],
    )
    .map_err(error)?;
    let id = db.last_insert_rowid();
    record(db, Some(id), "sign up", now)?;
    Ok(id)
}

pub async fn sign_up(
    State(server): State<Arc<Server>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: String,
) -> Result<Response, Failure> {
    let [email, name, password] = fields(&body, ["email", "name", "password"])?;
    let token = serde_json::from_str::<Value>(&body).map_or(String::new(), |value| {
        value["token"].as_str().unwrap_or_default().to_owned()
    });
    let email = accounts::clean_email(&email)?;
    let name = accounts::clean_name(&name)?;
    // A few accounts per address and hour, so a script cannot fill the server.
    let address = server.address(peer, &headers);
    server
        .clone()
        .blocking(move |server| {
            allowed(&server.db(), &token)?;
            if !server
                .limits
                .take(&format!("sign-up:{address}"), 5, 3600, now())
            {
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    "Too many accounts were created from your network. Please try again later."
                        .into(),
                ));
            }
            accounts::check_password(&password, &email)?;
            let hash = server.hash(&password)?;
            let db = server.db();
            let id = register(&db, &email, &name, &hash, now())?;
            let session = accounts::start_session(&db, id, now())?;
            let user = User {
                id,
                email,
                name,
                admin: false,
            };
            Ok(server.signed_in(&user, &session))
        })
        .await
}

/// The sign-up setting and, when it uses one, the link to share.
pub async fn setting(State(server): State<Arc<Server>>) -> Result<String, Failure> {
    let origin = server.origin.clone();
    let sandboxed = server.sandbox.is_some();
    server
        .run(move |db| {
            let mode = mode(db)?;
            let mut answer = json!({"mode": mode.name(), "sandboxed": sandboxed});
            if mode == Mode::Link {
                answer["link"] = format!("{origin}/register#{}", link_token(db)?).into();
            }
            Ok(answer.to_string())
        })
        .await
}

pub async fn change(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    body: String,
) -> Result<String, Failure> {
    let by = super::http::me(visitor)?.user.id;
    let [name] = fields(&body, ["mode"])?;
    let mode = Mode::parse(&name).ok_or((
        StatusCode::BAD_REQUEST,
        "Choose a sign-up setting.".to_owned(),
    ))?;
    let sandboxed = server.sandbox.is_some();
    server
        .run(move |db| set_mode(db, mode, sandboxed, by))
        .await?;
    setting(State(server)).await
}

/// Make a new sign-up link. The old one stops working.
pub async fn new_link(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
) -> Result<String, Failure> {
    let by = super::http::me(visitor)?.user.id;
    server
        .run(move |db| {
            set_meta(db, LINK_KEY, &new_token()?)?;
            record(db, Some(by), "reset sign-up link", now())
        })
        .await?;
    setting(State(server)).await
}

#[cfg(test)]
mod tests {
    use super::super::db::memory;
    use super::*;

    #[test]
    fn sign_up_follows_the_setting() {
        let db = memory();
        assert_eq!(mode(&db).unwrap(), Mode::Closed);
        assert!(allowed(&db, "").is_err());
        assert!(set_mode(&db, Mode::Open, false, 1).is_err());
        set_mode(&db, Mode::Link, false, 1).unwrap();
        let token = link_token(&db).unwrap();
        assert!(allowed(&db, "").is_err() && allowed(&db, "wrong").is_err());
        allowed(&db, &token).unwrap();
        set_mode(&db, Mode::Open, true, 1).unwrap();
        allowed(&db, "").unwrap();
        let id = register(&db, "eve@x", "Eve", "hash", 2).unwrap();
        assert!(register(&db, "eve@x", "Eve", "hash", 2).is_err());
        let confirmed: bool = db
            .query_row(
                "SELECT email_confirmed FROM users WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!confirmed);
    }
}
