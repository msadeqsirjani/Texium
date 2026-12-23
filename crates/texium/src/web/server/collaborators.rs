//! Requests of the share dialog, and of the pages that accept invites and links.
//! Texium sends no email, so each new invite comes back with its link to copy.
use super::super::{policy::Role, Failure};
use super::{
    http::{fields, me, Guest},
    library::Access,
    now,
    sharing::{self, parse_role},
    Server,
};
use axum::{
    extract::{Path as Route, State},
    http::StatusCode,
    Extension,
};
use serde_json::{json, Value};
use std::sync::Arc;

impl Server {
    fn invite_link(&self, token: &str) -> String {
        format!("{}/invite#{token}", self.origin)
    }
    fn share_link(&self, token: &str) -> String {
        format!("{}/join#{token}", self.origin)
    }
}

fn project_name(db: &rusqlite::Connection, id: &str) -> Result<String, Failure> {
    db.query_row("SELECT name FROM projects WHERE id = ?1", [id], |row| {
        row.get(0)
    })
    .map_err(super::super::error)
}

fn json_body(body: &str) -> Result<Value, Failure> {
    serde_json::from_str(body).map_err(|_| (StatusCode::BAD_REQUEST, "Invalid request.".into()))
}

pub async fn list(
    State(server): State<Arc<Server>>,
    Extension(access): Extension<Access>,
) -> Result<String, Failure> {
    let owner = access.role == Role::Owner;
    let origin = server.clone();
    let mut answer = server
        .run(move |db| sharing::describe(db, &access.id, owner, now()))
        .await?;
    if let Some(links) = answer.get_mut("links").and_then(Value::as_object_mut) {
        for token in links.values_mut() {
            *token = origin.share_link(token.as_str().unwrap_or_default()).into();
        }
    }
    Ok(answer.to_string())
}

pub async fn invite(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(access): Extension<Access>,
    body: String,
) -> Result<String, Failure> {
    let user = me(visitor)?.user;
    let [email, role] = fields(&body, ["email", "role"])?;
    let role = parse_role(&role)?;
    // Overleaf allows 100 invites per person in 30 minutes.
    if !server
        .limits
        .take(&format!("invite:{}", user.id), 100, 1800, now())
    {
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            "Too many invites. Please wait a while.".into(),
        ));
    }
    let sender = user.name.clone();
    let (invite, token, project) = server
        .run(move |db| {
            let (invite, token) = sharing::invite(db, &access.id, &user, &email, role, now())?;
            Ok((invite, token, project_name(db, &access.id)?))
        })
        .await?;
    let link = server.invite_link(&token);
    let to = invite["email"].as_str().unwrap_or_default().to_owned();
    let emailed = server.email_invite(&to, &sender, &project, &link);
    Ok(json!({"invite": invite, "link": link, "emailed": emailed}).to_string())
}

pub async fn resend(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(access): Extension<Access>,
    Route(id): Route<i64>,
) -> Result<String, Failure> {
    let sender = me(visitor)?.user.name;
    let (email, token, project) = server
        .run(move |db| {
            let (email, token) = sharing::resend(db, &access.id, id, now())?;
            Ok((email, token, project_name(db, &access.id)?))
        })
        .await?;
    let link = server.invite_link(&token);
    let emailed = server.email_invite(&email, &sender, &project, &link);
    Ok(json!({"email": email, "link": link, "emailed": emailed}).to_string())
}

pub async fn revoke(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(access): Extension<Access>,
    Route(id): Route<i64>,
) -> Result<&'static str, Failure> {
    let by = me(visitor)?.user.id;
    server
        .run(move |db| sharing::revoke(db, &access.id, id, by, now()))
        .await?;
    Ok("{}")
}

pub async fn change_member(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(access): Extension<Access>,
    Route(user): Route<i64>,
    body: String,
) -> Result<&'static str, Failure> {
    let project = access.id.clone();
    let by = me(visitor)?.user.id;
    let [role] = fields(&body, ["role"])?;
    let role = parse_role(&role)?;
    server
        .run(move |db| sharing::set_role(db, &access.id, user, role, by, now()))
        .await?;
    server.announce(&project, json!({"type": "access"}));
    Ok("{}")
}

pub async fn remove_member(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(access): Extension<Access>,
    Route(user): Route<i64>,
) -> Result<&'static str, Failure> {
    let project = access.id.clone();
    let by = me(visitor)?.user.id;
    server
        .run(move |db| sharing::remove(db, &access.id, user, by, now()))
        .await?;
    server.depart(&project, user);
    server.announce(&project, json!({"type": "access"}));
    Ok("{}")
}

/// Leave a project shared with you. Owners give the project away first.
pub async fn leave(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(access): Extension<Access>,
) -> Result<&'static str, Failure> {
    let project = access.id.clone();
    let user = me(visitor)?.user.id;
    if access.role == Role::Owner {
        return Err((
            StatusCode::CONFLICT,
            "You own this project. Make someone else the owner before you leave.".into(),
        ));
    }
    server
        .run(move |db| sharing::remove(db, &access.id, user, user, now()))
        .await?;
    server.depart(&project, user);
    server.announce(&project, json!({"type": "access"}));
    Ok("{}")
}

pub async fn transfer(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(access): Extension<Access>,
    body: String,
) -> Result<&'static str, Failure> {
    let project = access.id.clone();
    let by = me(visitor)?.user.id;
    let to = json_body(&body)?["user"]
        .as_i64()
        .ok_or((StatusCode::BAD_REQUEST, "Choose the new owner.".to_owned()))?;
    server
        .clone()
        .blocking(move |server| sharing::transfer(&mut server.db(), &access.id, to, by, now()))
        .await?;
    server.announce(&project, json!({"type": "access"}));
    Ok("{}")
}

pub async fn links(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Extension(access): Extension<Access>,
    body: String,
) -> Result<&'static str, Failure> {
    let project = access.id.clone();
    let by = me(visitor)?.user.id;
    let on = json_body(&body)?["enabled"]
        .as_bool()
        .ok_or((StatusCode::BAD_REQUEST, "Invalid request.".to_owned()))?;
    let revoked = server
        .run(move |db| {
            sharing::set_link_sharing(db, &access.id, on, by, now())?;
            if on {
                Ok(Vec::new())
            } else {
                sharing::linked_users(db, &access.id)
            }
        })
        .await?;
    for user in revoked {
        server.depart(&project, user);
    }
    server.announce(&project, json!({"type": "access"}));
    Ok("{}")
}

/// Invites waiting for the visitor, shown on the project list.
pub async fn pending(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
) -> Result<String, Failure> {
    let user = me(visitor)?.user;
    let found = server
        .run(move |db| sharing::pending(db, &user, now()))
        .await?;
    Ok(found.to_string())
}

pub async fn accept_pending(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Route(id): Route<i64>,
) -> Result<String, Failure> {
    let user = me(visitor)?.user;
    let project = server
        .run(move |db| sharing::accept_own(db, id, &user, now()))
        .await?;
    Ok(json!({"id": project}).to_string())
}

/// What an invite or sharing link offers. `accept: true` joins the project.
pub async fn open_invite(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    body: String,
) -> Result<String, Failure> {
    let user = me(visitor)?.user;
    let value = json_body(&body)?;
    let token = value["token"].as_str().unwrap_or_default().to_owned();
    let accept = value["accept"].as_bool() == Some(true);
    server
        .run(move |db| {
            Ok(if accept {
                json!({"id": sharing::accept_invite(db, &token, &user, now())?})
            } else {
                sharing::view_invite(db, &token, now())?
            }
            .to_string())
        })
        .await
}

pub async fn open_link(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    body: String,
) -> Result<String, Failure> {
    let user = me(visitor)?.user;
    let value = json_body(&body)?;
    let token = value["token"].as_str().unwrap_or_default().to_owned();
    let accept = value["accept"].as_bool() == Some(true);
    server
        .run(move |db| {
            Ok(if accept {
                json!({"id": sharing::join_link(db, &token, &user, now())?})
            } else {
                sharing::view_link(db, &token)?
            }
            .to_string())
        })
        .await
}
