//! Git operations for authenticated project owners. Git data resides alongside
//! the projects directory, outside the compilation sandbox's writable tree.
use super::{
    http::{me, Guest},
    library::Access,
    quota, Server,
};
use crate::web::{
    git::{self, ServerGit},
    Failure, Session,
};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Extension,
};
use serde_json::Value;
use std::sync::Arc;

fn credentials(
    server: &Server,
    access: &Access,
    visitor: Guest,
    token: String,
) -> Result<ServerGit, Failure> {
    let user = me(visitor.0)?.user;
    let directory = server.data.join("git").join(&access.id);
    if !directory.is_dir() {
        return Err((
            StatusCode::BAD_REQUEST,
            "Import a GitHub repository to use Git in this project.".into(),
        ));
    }
    Ok(ServerGit {
        directory,
        name: user.name,
        email: user.email,
        token,
    })
}

pub async fn info(
    State(server): State<Arc<Server>>,
    visitor: Guest,
    Extension(access): Extension<Access>,
    Extension(session): Extension<Arc<Session>>,
) -> Result<String, Failure> {
    let credentials = credentials(&server, &access, visitor, String::new())?;
    git::info_for(session, Some(credentials)).await
}

pub async fn operation(
    State(server): State<Arc<Server>>,
    visitor: Guest,
    Extension(access): Extension<Access>,
    Extension(session): Extension<Arc<Session>>,
    headers: HeaderMap,
    body: String,
) -> Result<String, Failure> {
    let value: Value = serde_json::from_str(&body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid Git operation.".into()))?;
    let credentials = credentials(
        &server,
        &access,
        visitor.clone(),
        git::token(&value, value["action"] == "push")?,
    )?;
    let user = me(visitor.0)?.user;
    let id = access.id;
    server.run(move |db| quota::room_for(db, user.id)).await?;
    let result = git::operation_for(session, headers, body, Some(credentials)).await;
    // Fetches and failed merges can grow the object database too.
    server
        .blocking(move |server| {
            quota::record_size(&server.db(), &id, quota::project_size(&server.data, &id))
        })
        .await?;
    result
}
