//! The project list and the open project, for one signed-in person. The answers
//! have the same shape as those of a local session, so both use the same pages.
use super::super::{
    documents, git,
    policy::{allows, Capability, Role},
    projects, Failure, Session,
};
use super::{
    http::{me, Guest},
    now, quota,
    store::{self, Setting},
    Server,
};
use axum::{
    body::Bytes,
    extract::{Path as Route, State},
    http::{header, StatusCode},
    response::IntoResponse,
    Extension,
};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};

/// The project of a request and what the visitor may do in it.
#[derive(Clone)]
pub struct Access {
    pub id: String,
    pub role: Role,
}

impl Server {
    /// Tell the open editors of a project about a change. Closed projects need no news.
    pub(super) fn announce(&self, id: &str, event: Value) {
        let open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = open.get(id) {
            session.events.emit(event, None);
        }
    }
    /// Someone lost a project: their cursor disappears with them.
    pub(super) fn depart(&self, id: &str, user: i64) {
        let open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = open.get(id) {
            session.presence.forget(user);
        }
    }
    fn folder(&self, id: &str) -> PathBuf {
        self.data.join("projects").join(id)
    }
    /// Find a project for a person, or refuse. Runs on every project request, so
    /// a change of role or owner counts at once.
    pub fn open(
        &self,
        id: &str,
        user: i64,
        needed: Capability,
    ) -> Result<(Arc<Session>, Access), Failure> {
        let (name, role) = store::access(&self.db(), id, user)?
            .ok_or((StatusCode::NOT_FOUND, "Project unavailable.".to_owned()))?;
        if !allows(role, needed) {
            return Err((
                StatusCode::FORBIDDEN,
                "Your role in this project does not allow this.".into(),
            ));
        }
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        let session = match open.get(id) {
            Some(session) => session.clone(),
            None => {
                let session = Arc::new(Session::open(self.folder(id))?);
                open.insert(id.to_owned(), session.clone());
                session
            }
        };
        *session.title.lock().unwrap_or_else(|e| e.into_inner()) = Some(name);
        let id = id.to_owned();
        Ok((session, Access { id, role }))
    }
}

pub async fn list(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
) -> Result<String, Failure> {
    let user = me(visitor)?.user;
    server
        .blocking(move |server| {
            let mut listed = store::list(&server.db(), user.id)?;
            listed.sort_by_key(|project| std::cmp::Reverse(project.opened));
            let items: Vec<Value> = listed
                .into_iter()
                .map(|project| {
                    let generation = server
                        .open
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .get(&project.id)
                        .and_then(|session| Some(session.tree.lock().ok()?.generation))
                        .unwrap_or_default();
                    let mut item = json!({
                        "id": project.id, "name": project.name, "recent": project.opened * 1000,
                        "meta": project.meta, "generation": generation, "role": project.role.name(),
                    });
                    projects::summarize(&server.folder(&project.id), &mut item);
                    item
                })
                .collect();
            Ok(Value::from(items).to_string())
        })
        .await
}

pub async fn create(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Route((template, name)): Route<(String, String)>,
    body: Bytes,
) -> Result<String, Failure> {
    let user = me(visitor)?.user;
    store::check_name(&name)?;
    // Overleaf allows 20 new projects per person in a minute.
    if !server
        .limits
        .take(&format!("create:{}", user.id), 20, 60, now())
    {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "You have created many projects in a short time. Wait a minute, then try again.".into(),
        ));
    }
    server
        .blocking(move |server| {
            quota::room_for(&server.db(), user.id)?;
            let db = || -> Result<store::DbGuard, Failure> { Ok(Box::new(server.db())) };
            let id = store::create(&server.data, &db, user.id, &name, now(), |dir, id| {
                if template != "git" {
                    return projects::fill(dir, &template, &body);
                }
                let value: Value = serde_json::from_slice(&body).map_err(projects::bad)?;
                let directory = server.data.join("git").join(id);
                std::fs::create_dir_all(directory.parent().unwrap())
                    .map_err(super::super::error)?;
                let credentials = git::ServerGit {
                    directory,
                    name: user.name.clone(),
                    email: user.email.clone(),
                    token: git::token(&value, false)?,
                };
                git::clone_server(dir, &body, &credentials)?;
                quota::check_import(
                    &server.db(),
                    user.id,
                    quota::measure(dir) + quota::measure(&credentials.directory),
                )
            })?;
            let size = quota::project_size(&server.data, &id);
            quota::record_size(&server.db(), &id, size)?;
            Ok(json!({"id": id}).to_string())
        })
        .await
}

pub async fn update(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Route(id): Route<String>,
    body: String,
) -> Result<&'static str, Failure> {
    let user = me(visitor)?.user;
    let meta = projects::metadata(&body)?;
    server
        .blocking(move |server| {
            let db = server.db();
            let (name, role) = store::access(&db, &id, user.id)?
                .ok_or((StatusCode::NOT_FOUND, "Project unavailable.".to_owned()))?;
            if let Some(wanted) = meta["displayName"]
                .as_str()
                .filter(|wanted| *wanted != name)
            {
                if role != Role::Owner {
                    return Err((
                        StatusCode::FORBIDDEN,
                        "Only the owner can rename a project.".into(),
                    ));
                }
                store::rename(&db, &id, wanted)?;
                server.announce(&id, json!({"type": "rename", "name": wanted}));
            }
            store::file_under(&db, &id, user.id, &meta)?;
            Ok("{}")
        })
        .await
}

pub async fn bundle(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    body: String,
) -> Result<impl IntoResponse, Failure> {
    let user = me(visitor)?.user;
    let chosen: Vec<(String, u64)> = serde_json::from_str(&body).map_err(projects::bad)?;
    if chosen.is_empty() || chosen.len() > 100 {
        return Err(projects::bad("Choose between 1 and 100 projects."));
    }
    let bytes = server
        .blocking(move |server| {
            let mut opened = Vec::new();
            for (id, generation) in chosen {
                let (session, _) = server.open(&id, user.id, Capability::Read)?;
                let name = session.title().unwrap_or_default();
                opened.push((name, session, generation));
            }
            projects::pack_all(&opened)
        })
        .await?;
    Ok(([(header::CONTENT_TYPE, "application/zip")], bytes))
}

pub async fn settings(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
) -> Result<String, Failure> {
    let user = me(visitor)?.user;
    let tags = server
        .run(move |db| store::setting(db, user.id, Setting::Tags))
        .await?;
    let tags: Value = tags
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| json!([]));
    Ok(json!({"name": user.name, "tags": tags, "admin": user.admin}).to_string())
}

/// Save tags. The name belongs to the account and changes on its own page.
pub async fn save_settings(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    body: String,
) -> Result<&'static str, Failure> {
    let user = me(visitor)?.user;
    let tags = projects::check_settings(&body)?["tags"].to_string();
    server
        .run(move |db| store::set_setting(db, user.id, Setting::Tags, &tags))
        .await?;
    Ok("{}")
}

pub async fn save_theme(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    body: String,
) -> Result<&'static str, Failure> {
    let user = me(visitor)?.user;
    if !projects::is_theme(&body) {
        return Err(projects::bad("Invalid theme."));
    }
    server
        .run(move |db| store::set_setting(db, user.id, Setting::Theme, &body))
        .await?;
    Ok("{}")
}

pub async fn project(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(session): Extension<Arc<Session>>,
    Extension(access): Extension<Access>,
) -> Result<String, Failure> {
    let user = me(visitor)?.user;
    server
        .blocking(move |server| {
            let own = {
                let db = server.db();
                store::mark_opened(&db, &access.id, user.id, now())?;
                store::setting(&db, user.id, Setting::Editor)?
            };
            let preferences = store::join_settings(documents::saved_preferences(&session), own);
            let mut answer: Value =
                serde_json::from_str(&documents::describe(&session, preferences)?)
                    .map_err(projects::bad)?;
            answer["role"] = access.role.name().into();
            answer["git"] = (access.role == Role::Owner
                && server.data.join("git").join(&access.id).is_dir())
            .into();
            answer["user"] = json!({"id": user.id, "name": user.name});
            Ok(answer.to_string())
        })
        .await
}

/// Save the settings of the person, and those of the project if their role allows it.
pub async fn preferences(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(session): Extension<Arc<Session>>,
    Extension(access): Extension<Access>,
    headers: axum::http::HeaderMap,
    body: String,
) -> Result<StatusCode, Failure> {
    let user = me(visitor)?.user;
    let (project, own) = store::split_settings(documents::check_preferences(&body)?);
    server
        .blocking(move |server| {
            if allows(access.role, Capability::Write) {
                documents::save_preferences(&session, &Value::Object(project).to_string())?;
                session
                    .events
                    .emit(json!({"type": "settings"}), Some(&headers));
            }
            let own = Value::Object(own).to_string();
            store::set_setting(&server.db(), user.id, Setting::Editor, &own)?;
            Ok(StatusCode::NO_CONTENT)
        })
        .await
}

/// Keep the project id of a link through the login page.
pub fn after_login(query: Option<&str>) -> String {
    match query {
        Some(query) if !query.is_empty() => format!("/login?{query}"),
        _ => "/login".to_owned(),
    }
}
