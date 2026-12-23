//! Requests for signing in and managing one's own account.
use super::super::{
    assets, auth, error,
    policy::{self, Capability},
    Author, Failure,
};
use super::{
    accounts::{self, Purpose, User, SESSION_SECONDS},
    library, now, quota, signup,
    store::{self, Setting},
    Server,
};
use axum::{
    extract::{ConnectInfo, MatchedPath, RawQuery, Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Redirect, Response},
    Extension,
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

/// The person behind a request, with the token of their session.
#[derive(Clone)]
pub struct Visitor {
    pub user: User,
    token: String,
}
impl Visitor {
    pub(super) fn recheck(&self, db: &Connection) -> Result<bool, Failure> {
        let visit = accounts::visit(db, &self.token, now())?
            .filter(|visit| visit.user.id == self.user.id)
            .ok_or((StatusCode::UNAUTHORIZED, "Log in to continue.".into()))?;
        Ok(visit.renewed)
    }
}

pub type Guest = Extension<Option<Visitor>>;

enum Gate {
    Open,
    SignedIn,
    Admin,
    Project(Capability),
}

// What a route needs before its handler runs. A route without an entry is refused.
fn gate(method: &Method, route: &str) -> Option<Gate> {
    let gate = match (method.as_str(), route) {
        // Invite pages explain themselves to visitors who are not signed in.
        (
            "GET",
            "/login" | "/setup" | "/activate" | "/reset" | "/invite" | "/join" | "/register"
            | "/confirm" | "/forgot",
        )
        | ("GET" | "POST", "/api/session")
        | ("POST", "/api/setup" | "/api/link" | "/api/password" | "/api/register")
        | ("POST", "/api/confirm" | "/api/password/reset") => Gate::Open,
        ("DELETE", "/api/projects/{id}") => Gate::SignedIn,
        ("GET", "/account")
        | ("DELETE", "/api/session")
        | ("PUT", "/api/account" | "/api/account/password")
        | ("GET" | "DELETE", "/api/account/sessions")
        | ("GET", "/api/account/usage")
        | ("POST", "/api/account/confirmation")
        | ("GET", "/api/invites")
        | ("POST", "/api/invites/{id}" | "/api/invite" | "/api/join") => Gate::SignedIn,
        ("GET", "/admin")
        | ("GET" | "POST", "/api/admin/users")
        | ("PUT" | "DELETE", "/api/admin/users/{id}")
        | ("POST", "/api/admin/users/{id}/link")
        | ("GET" | "PUT", "/api/admin/limits" | "/api/admin/signup")
        | ("POST", "/api/admin/signup/link") => Gate::Admin,
        // The handler saves only the settings that the role allows.
        ("PUT", "/api/preferences") => Gate::Project(Capability::Read),
        ("GET", "/api/sharing") => Gate::Project(Capability::Review),
        ("DELETE", "/api/sharing/membership") => Gate::Project(Capability::Read),
        (
            "POST",
            "/api/sharing/invites" | "/api/sharing/invites/{id}/resend" | "/api/sharing/owner",
        )
        | ("DELETE", "/api/sharing/invites/{id}")
        | ("PUT" | "DELETE", "/api/sharing/members/{user}")
        | ("PUT", "/api/sharing/links") => Gate::Project(Capability::Own),
        // "/" itself sends visitors without a session to the login page.
        _ => match policy::required(method, route)? {
            Capability::Asset => Gate::Open,
            Capability::Workspace => Gate::SignedIn,
            needed => Gate::Project(needed),
        },
    };
    Some(gate)
}

// Account requests carry JSON. Project requests also carry sources and archives.
fn needs_json(path: &str) -> bool {
    !path.starts_with("/api/")
        || path.starts_with("/api/projects/git/")
        || [
            "git", "session", "setup", "link", "password", "account", "admin", "sharing",
            "invites", "invite", "join", "register", "confirm",
        ]
        .iter()
        .any(|name| path[5..].split('/').next() == Some(name))
}

impl Server {
    fn cookie_name(&self) -> &'static str {
        // Browsers accept a __Host- cookie only over HTTPS and only for this host.
        if self.secure() {
            "__Host-texium"
        } else {
            "texium"
        }
    }
    fn cookie(&self, token: &str, seconds: i64) -> header::HeaderValue {
        let secure = if self.secure() { "; Secure" } else { "" };
        format!(
            "{}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={seconds}{secure}",
            self.cookie_name()
        )
        .parse()
        .expect("cookie from known characters")
    }
    fn token(&self, headers: &HeaderMap) -> Option<String> {
        headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(';'))
            .find_map(|pair| {
                let (name, value) = pair.trim().split_once('=')?;
                (name == self.cookie_name()).then(|| value.to_owned())
            })
            .filter(|token| token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()))
    }
    // A proxy on this machine names the browser in the last X-Forwarded-For entry.
    pub(super) fn address(&self, peer: SocketAddr, headers: &HeaderMap) -> IpAddr {
        let forwarded = headers
            .get_all("x-forwarded-for")
            .iter()
            .next_back()
            .and_then(|value| value.to_str().ok()?.rsplit(',').next()?.trim().parse().ok());
        match forwarded {
            Some(address) if self.secure() && peer.ip().is_loopback() => address,
            _ => peer.ip(),
        }
    }
}

/// Check host, origin, body type and session before any handler runs.
pub async fn guard(State(server): State<Arc<Server>>, mut req: Request, next: Next) -> Response {
    let path = req.uri().path().to_owned();
    let headers = req.headers();
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok());
    if host.is_none_or(|h| !h.eq_ignore_ascii_case(server.host())) {
        return (
            StatusCode::MISDIRECTED_REQUEST,
            "Open this server through its own address.",
        )
            .into_response();
    }
    let reads = matches!(*req.method(), Method::GET | Method::HEAD);
    if !reads {
        // Another site can make a browser send the cookie, but not this origin or body type.
        let origin = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok());
        let json = !needs_json(&path)
            || headers
                .get(header::CONTENT_TYPE)
                .is_some_and(|t| t.as_bytes().starts_with(b"application/json"));
        if origin != Some(&server.origin) || !json {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    let token = server.token(headers);
    let visitor = match &token {
        None => Ok(None),
        Some(token) => {
            let token = token.clone();
            server
                .run(move |db| accounts::visit(db, &token, now()))
                .await
        }
    };
    let visit = match visitor {
        Ok(visit) => visit,
        Err(failure) => return finish(failure.into_response(), &path),
    };
    let mut renewed = visit.as_ref().is_some_and(|visit| visit.renewed);
    let visitor = visit.zip(token).map(|(visit, token)| Visitor {
        user: visit.user,
        token,
    });
    let mut changed = None;
    let mut release = None;
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(|path| path.as_str().to_owned());
    if let Some(route) = route {
        let Some(gate) = gate(req.method(), &route) else {
            return finish(StatusCode::METHOD_NOT_ALLOWED.into_response(), &path);
        };
        let refusal = match (&gate, &visitor) {
            (Gate::Open, _) => None,
            (_, None) if route.starts_with("/api/") => {
                Some((StatusCode::UNAUTHORIZED, "Log in to continue.").into_response())
            }
            (_, None) => Some(Redirect::to("/login").into_response()),
            (Gate::Admin, Some(visitor)) if !visitor.user.admin => {
                Some(if reads && route == "/admin" {
                    Redirect::to("/").into_response()
                } else {
                    (StatusCode::FORBIDDEN, "Only administrators can do this.").into_response()
                })
            }
            _ => None,
        };
        if let Some(refusal) = refusal {
            return finish(refusal, &path);
        }
        if let (Gate::Project(needed), Some(visitor)) = (gate, &visitor) {
            let id = project_id(&req);
            let user = visitor.user.id;
            // Overleaf allows 200 compiles per person in 10 minutes.
            if route == "/api/build"
                && !server
                    .limits
                    .take(&format!("build:{user}"), 200, 600, now())
            {
                let refusal = (
                    StatusCode::TOO_MANY_REQUESTS,
                    "You have compiled too often. Wait a few minutes, then compile again.",
                );
                return finish(refusal.into_response(), &path);
            }
            let grows = matches!(needed, Capability::Write | Capability::Comment)
                && matches!(*req.method(), Method::PUT | Method::POST | Method::PATCH);
            if grows || (needed == Capability::Write && !reads) {
                changed = Some(id.clone());
            }
            let opened = server
                .clone()
                .blocking(move |server| {
                    let opened = server.open(&id, user, needed)?;
                    if grows {
                        quota::room_in(&server.db(), &id, user)?;
                    }
                    Ok(opened)
                })
                .await;
            match opened {
                Ok((session, access)) => {
                    let name = visitor.user.name.clone();
                    req.extensions_mut().insert(Author {
                        id: user,
                        name,
                        role: access.role,
                    });
                    // A long poll, conversion, archive or build can outlast the
                    // caller's authorization. Check again at response release.
                    if reads
                        || matches!(
                            route.as_str(),
                            "/api/live/poll"
                                | "/api/build"
                                | "/api/git"
                                | "/api/sharing/invites"
                                | "/api/sharing/invites/{id}/resend"
                        )
                    {
                        release = Some((access.clone(), needed, visitor.clone()));
                    }
                    req.extensions_mut().insert(session);
                    req.extensions_mut().insert(access);
                }
                Err(failure) => return finish(failure.into_response(), &path),
            }
        }
    }
    let token = visitor.as_ref().map(|visitor| visitor.token.clone());
    req.extensions_mut().insert(visitor);
    let mut res = next.run(req).await;
    // Measure the project again after it changed, without delaying the answer.
    if let (Some(id), true) = (changed, res.status().is_success()) {
        let server = server.clone();
        tokio::spawn(server.blocking(move |server| {
            let size = quota::project_size(&server.data, &id);
            quota::record_size(&server.db(), &id, size)
        }));
    }
    if let Some((access, needed, visitor)) = release {
        let checked = server
            .run(move |db| {
                let renewed = visitor.recheck(db)?;
                let (_, role) = store::access(db, &access.id, visitor.user.id)?
                    .ok_or((StatusCode::NOT_FOUND, "Project unavailable.".into()))?;
                if !policy::allows(role, needed) {
                    return Err((
                        StatusCode::FORBIDDEN,
                        "Your role in this project does not allow this.".into(),
                    ));
                }
                if role < access.role {
                    // Some read routes include role-dependent content (for example
                    // suggestions or owner-only share links). Retry with fresh rights.
                    return Err((
                        StatusCode::CONFLICT,
                        "Project access changed. Refresh and try again.".into(),
                    ));
                }
                Ok(renewed)
            })
            .await;
        match checked {
            Ok(refresh) => renewed |= refresh,
            Err(failure) => return finish(failure.into_response(), &path),
        }
    }
    if let (true, Some(token)) = (renewed, token) {
        // Signing in or out sets its own cookie.
        if !res.headers().contains_key(header::SET_COOKIE) {
            res.headers_mut()
                .insert(header::SET_COOKIE, server.cookie(&token, SESSION_SECONDS));
        }
    }
    finish(res, &path)
}

fn project_id(req: &Request) -> String {
    req.headers()
        .get("x-texium-project")
        .and_then(|id| id.to_str().ok())
        .unwrap_or_default()
        .to_owned()
}

fn finish(mut res: Response, path: &str) -> Response {
    auth::harden(&mut res, path);
    res
}

pub fn fields<const N: usize>(body: &str, names: [&str; N]) -> Result<[String; N], Failure> {
    let value: Value = serde_json::from_str(body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid request.".to_owned()))?;
    let mut missing = false;
    let found = names.map(|name| match value[name].as_str() {
        Some(text) => text.to_owned(),
        None => {
            missing = true;
            String::new()
        }
    });
    if missing {
        return Err((StatusCode::BAD_REQUEST, "Fill in every field.".into()));
    }
    Ok(found)
}

fn describe(user: &User) -> Value {
    json!({"email": user.email, "name": user.name, "admin": user.admin})
}

/// The project list, or one project with ?project=ID.
pub async fn home(
    State(server): State<Arc<Server>>,
    visitor: Guest,
    RawQuery(query): RawQuery,
) -> Result<Response, Failure> {
    if let Some(visitor) = visitor.0 {
        let theme = server
            .run(move |db| store::setting(db, visitor.user.id, Setting::Theme))
            .await?;
        return Ok(assets::page(theme.as_deref().unwrap_or("system"), true).into_response());
    }
    let ready = server.run(accounts::has_users).await?;
    let page = if ready {
        library::after_login(query.as_deref())
    } else {
        "/setup".into()
    };
    Ok(Redirect::to(&page).into_response())
}

/// Account pages. Their scripts read one-time tokens from the URL fragment,
/// which browsers never send to the server.
pub async fn page(visitor: Guest, route: MatchedPath) -> Response {
    if visitor.0.is_some() && matches!(route.as_str(), "/login" | "/register") {
        return Redirect::to("/").into_response();
    }
    assets::page("system", true).into_response()
}

pub async fn session(State(server): State<Arc<Server>>, visitor: Guest) -> Result<String, Failure> {
    let id = visitor.0.as_ref().map(|visitor| visitor.user.id);
    let (ready, open, confirmed) = server
        .run(move |db| {
            let confirmed = id.map(|id| signup::confirmed(db, id)).transpose()?;
            let open = signup::mode(db)? == signup::Mode::Open;
            Ok((accounts::has_users(db)?, open, confirmed))
        })
        .await?;
    let mut user = visitor.0.map(|v| describe(&v.user));
    if let (Some(user), Some(confirmed)) = (&mut user, confirmed) {
        user["confirmed"] = confirmed.into();
    }
    // The login page offers to register only when anyone may, and a reset by email.
    let mail = server.mail.is_some();
    Ok(json!({"user": user, "ready": ready, "signUp": open, "mail": mail}).to_string())
}

impl Server {
    pub(super) fn signed_in(&self, user: &User, token: &str) -> Response {
        signed_in(self, user, token)
    }
    pub(super) fn hash(&self, password: &str) -> Result<String, Failure> {
        hashing(self, || accounts::hash_password(password))
    }
}

fn signed_in(server: &Server, user: &User, token: &str) -> Response {
    (
        [(header::SET_COOKIE, server.cookie(token, SESSION_SECONDS))],
        describe(user).to_string(),
    )
        .into_response()
}

// Hashing is slow on purpose. One at a time keeps a flood of attempts from using every core.
fn hashing<T>(server: &Server, work: impl FnOnce() -> T) -> T {
    let _turn = server.hashing.lock().unwrap_or_else(|e| e.into_inner());
    work()
}

fn slow_down() -> Failure {
    (
        StatusCode::TOO_MANY_REQUESTS,
        "This account has had too many login requests. Please wait 2 minutes before trying to log in again.".into(),
    )
}

pub async fn sign_in(
    State(server): State<Arc<Server>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: String,
) -> Result<Response, Failure> {
    let [email, password] = fields(&body, ["email", "password"])?;
    let email = email.trim().to_lowercase();
    let address = server.address(peer, &headers);
    // Ten attempts per email in two minutes, as in Overleaf, and more per address.
    let key = format!("login:{email}");
    if !server.limits.take(&key, 10, 120, now())
        || !server
            .limits
            .take(&format!("address:{address}"), 60, 120, now())
    {
        return Err(slow_down());
    }
    server
        .clone()
        .blocking(move |server| {
            let found = accounts::find(&server.db(), &email)?;
            let stored = found.as_ref().and_then(|(_, hash, _)| hash.as_deref());
            let correct = password.len() <= 1024
                && hashing(server, || accounts::verify_password(&password, stored));
            let Some((user, _, suspended)) = found.filter(|_| correct) else {
                return Err((
                    StatusCode::UNAUTHORIZED,
                    "Your email or password is incorrect. Please try again.".into(),
                ));
            };
            if suspended {
                return Err((
                    StatusCode::FORBIDDEN,
                    "This account is suspended. Contact your administrator.".into(),
                ));
            }
            let token = accounts::start_session(&server.db(), user.id, now())?;
            server.limits.clear(&key);
            Ok(signed_in(server, &user, &token))
        })
        .await
}

pub async fn sign_out(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
) -> Result<Response, Failure> {
    if let Some(visitor) = visitor {
        server
            .run(move |db| accounts::end_session(db, &visitor.token))
            .await?;
    }
    Ok(([(header::SET_COOKIE, server.cookie("", 0))], "{}").into_response())
}

pub async fn set_up(State(server): State<Arc<Server>>, body: String) -> Result<Response, Failure> {
    let [token, email, name, password] = fields(&body, ["token", "email", "name", "password"])?;
    let email = accounts::clean_email(&email)?;
    let name = accounts::clean_name(&name)?;
    server
        .clone()
        .blocking(move |server| {
            // Check the link before spending time on the password.
            accounts::read_link(&server.db(), &token, now())?;
            accounts::check_password(&password, &email)?;
            let hash = hashing(server, || accounts::hash_password(&password))?;
            let mut db = server.db();
            let id = accounts::set_up(&mut db, &token, &email, &name, &hash, now())?;
            let session = accounts::start_session(&db, id, now())?;
            let user = User {
                id,
                email,
                name,
                admin: true,
            };
            Ok(signed_in(server, &user, &session))
        })
        .await
}

pub async fn link(State(server): State<Arc<Server>>, body: String) -> Result<String, Failure> {
    let [token] = fields(&body, ["token"])?;
    let link = server
        .run(move |db| accounts::read_link(db, &token, now()))
        .await?;
    Ok(
        json!({"purpose": link.purpose.name(), "user": link.user.map(|user| describe(&user))})
            .to_string(),
    )
}

pub async fn set_password(
    State(server): State<Arc<Server>>,
    body: String,
) -> Result<Response, Failure> {
    let [token, name, password] = fields(&body, ["token", "name", "password"])?;
    server
        .clone()
        .blocking(move |server| {
            let link = accounts::read_link(&server.db(), &token, now())?;
            let mut user = link.user.ok_or_else(accounts::expired)?;
            if link.purpose == Purpose::Activate {
                user.name = accounts::clean_name(&name)?;
            }
            accounts::check_password(&password, &user.email)?;
            let hash = hashing(server, || accounts::hash_password(&password))?;
            let mut db = server.db();
            accounts::use_link(&mut db, &token, Some(&user.name), &hash, now())?;
            server.limits.clear(&format!("login:{}", user.email));
            let session = accounts::start_session(&db, user.id, now())?;
            Ok(signed_in(server, &user, &session))
        })
        .await
}

pub fn me(visitor: Option<Visitor>) -> Result<Visitor, Failure> {
    visitor.ok_or((StatusCode::UNAUTHORIZED, "Log in to continue.".into()))
}

pub async fn rename(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    body: String,
) -> Result<String, Failure> {
    let visitor = me(visitor)?;
    let [name] = fields(&body, ["name"])?;
    let name = accounts::clean_name(&name)?;
    server
        .run(move |db| {
            accounts::rename(db, visitor.user.id, &name)?;
            Ok(describe(&User {
                name,
                ..visitor.user
            })
            .to_string())
        })
        .await
}

pub async fn change_password(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    body: String,
) -> Result<&'static str, Failure> {
    let visitor = me(visitor)?;
    let [current, password] = fields(&body, ["current", "password"])?;
    // A stolen session must not allow endless guesses at the password.
    let key = format!("change:{}", visitor.user.id);
    if !server.limits.take(&key, 10, 120, now()) {
        return Err(slow_down());
    }
    server
        .clone()
        .blocking(move |server| {
            let stored = accounts::find(&server.db(), &visitor.user.email)?.and_then(|(_, hash, _)| hash);
            if current.len() > 1024
                || !hashing(server, || accounts::verify_password(&current, stored.as_deref()))
            {
                return Err((StatusCode::FORBIDDEN, "Your old password is wrong.".into()));
            }
            if current == password {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "The password you entered is the same as your current password. Please try a different password.".into(),
                ));
            }
            accounts::check_password(&password, &visitor.user.email)?;
            let hash = hashing(server, || accounts::hash_password(&password))?;
            let mut db = server.db();
            accounts::change_password(&mut db, visitor.user.id, &hash, &visitor.token, now())?;
            server.limits.clear(&key);
            Ok("{}")
        })
        .await
}

/// How much storage the visitor's projects use.
pub async fn usage(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
) -> Result<String, Failure> {
    let user = me(visitor)?.user.id;
    let usage = server.run(move |db| quota::usage(db, user)).await?;
    Ok(json!({"used": usage.used, "limit": usage.limit}).to_string())
}

pub async fn sessions(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
) -> Result<String, Failure> {
    let visitor = me(visitor)?;
    let list = server
        .run(move |db| accounts::other_sessions(db, visitor.user.id, &visitor.token, now()))
        .await?;
    Ok(Value::from(
        list.into_iter()
            .map(|(created, seen)| json!({"created": created * 1000, "seen": seen * 1000}))
            .collect::<Vec<_>>(),
    )
    .to_string())
}

pub async fn end_sessions(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
) -> Result<&'static str, Failure> {
    let visitor = me(visitor)?;
    server
        .run(move |db| accounts::end_other_sessions(db, visitor.user.id, &visitor.token))
        .await?;
    Ok("{}")
}

impl Server {
    pub fn db(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.database.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// Run a short query away from the async threads.
    pub async fn run<T: Send + 'static>(
        self: &Arc<Self>,
        query: impl FnOnce(&Connection) -> Result<T, Failure> + Send + 'static,
    ) -> Result<T, Failure> {
        self.clone()
            .blocking(move |server| query(&server.db()))
            .await
    }
    pub async fn blocking<T: Send + 'static>(
        self: Arc<Self>,
        work: impl FnOnce(&Server) -> Result<T, Failure> + Send + 'static,
    ) -> Result<T, Failure> {
        tokio::task::spawn_blocking(move || work(&self))
            .await
            .map_err(error)?
    }
}
