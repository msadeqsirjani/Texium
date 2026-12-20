//! User administration. Only administrators reach these routes.
use super::super::Failure;
use super::{
    accounts::{self, Purpose},
    http::{fields, me, Guest},
    now, quota, store, Server,
};
use axum::{
    extract::{Path as Route, State},
    http::StatusCode,
    Extension,
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::sync::Arc;

pub async fn list(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
) -> Result<String, Failure> {
    let me = me(visitor)?.user.id;
    server
        .run(move |db| {
            let mut list = Vec::new();
            for person in store::people(db)? {
                let usage = quota::usage(db, person.user.id)?;
                list.push(json!({
                    "id": person.user.id, "email": person.user.email, "name": person.user.name,
                    "admin": person.user.admin, "suspended": person.suspended,
                    "activated": person.activated, "projects": person.projects,
                    "seen": person.last_seen.map(|time| time * 1000), "you": person.user.id == me,
                    "confirmed": person.confirmed,
                    "storage": {"used": usage.used, "limit": usage.limit, "custom": usage.custom},
                }));
            }
            Ok(Value::from(list).to_string())
        })
        .await
}

/// A link the person uses to choose a password, and how long it works.
pub fn password_link(
    db: &Connection,
    origin: &str,
    id: i64,
    activated: bool,
) -> Result<(String, &'static str), Failure> {
    let (purpose, time) = match activated {
        true => (Purpose::Reset, "1 hour"),
        // Someone who never chose a password still needs to activate the account.
        false => (Purpose::Activate, "7 days"),
    };
    let token = accounts::create_link(db, Some(id), purpose, now())?;
    Ok((format!("{origin}/{}#{token}", purpose.name()), time))
}

pub async fn add(State(server): State<Arc<Server>>, body: String) -> Result<String, Failure> {
    let [email, name] = fields(&body, ["email", "name"])?;
    let email = accounts::clean_email(&email)?;
    let name = accounts::clean_name(&name)?;
    let origin = server.origin.clone();
    let to = email.clone();
    let (link, time) = server
        .run(move |db| {
            let id = accounts::add_user(db, &email, &name, now())?;
            password_link(db, &origin, id, false)
        })
        .await?;
    let emailed = server.email_password(&to, &link, true);
    Ok(json!({"link": link, "time": time, "emailed": emailed}).to_string())
}

pub async fn link(
    State(server): State<Arc<Server>>,
    Route(id): Route<i64>,
) -> Result<String, Failure> {
    let origin = server.origin.clone();
    let (link, time, to, activated) = server
        .run(move |db| {
            let person = find(db, id)?;
            let (link, time) = password_link(db, &origin, id, person.activated)?;
            Ok((link, time, person.user.email, person.activated))
        })
        .await?;
    let emailed = server.email_password(&to, &link, !activated);
    Ok(json!({"link": link, "time": time, "emailed": emailed}).to_string())
}

fn find(db: &Connection, id: i64) -> Result<store::Person, Failure> {
    store::people(db)?
        .into_iter()
        .find(|person| person.user.id == id)
        .ok_or((
            StatusCode::NOT_FOUND,
            "This account no longer exists.".into(),
        ))
}

// An administrator cannot lock themselves out, so the server always keeps one.
fn not_myself(visitor: Option<super::http::Visitor>, id: i64) -> Result<i64, Failure> {
    let me = me(visitor)?.user.id;
    if me == id {
        return Err((
            StatusCode::CONFLICT,
            "You cannot change your own account here. Ask another administrator.".into(),
        ));
    }
    Ok(me)
}

pub async fn change(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Route(id): Route<i64>,
    body: String,
) -> Result<&'static str, Failure> {
    let value: Value = serde_json::from_str(&body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid request.".to_owned()))?;
    // Administrators may change their own storage, but not lock themselves out.
    let me = if value.get("suspended").is_some() || value.get("admin").is_some() {
        not_myself(visitor, id)?
    } else {
        me(visitor)?.user.id
    };
    server
        .run(move |db| {
            find(db, id)?;
            if let Some(suspended) = value["suspended"].as_bool() {
                accounts::suspend(db, id, suspended, me, now())?;
            }
            if let Some(admin) = value["admin"].as_bool() {
                accounts::set_admin(db, id, admin, me, now())?;
            }
            // A number sets the person's own storage limit. null returns them to the default.
            if let Some(limit) = value.get("storageLimit") {
                quota::set_user_limit(db, id, limit.as_i64())?;
            }
            Ok("{}")
        })
        .await
}

pub async fn delete(
    State(server): State<Arc<Server>>,
    Extension(visitor): Guest,
    Route(id): Route<i64>,
) -> Result<&'static str, Failure> {
    not_myself(visitor, id)?;
    server.run(move |db| store::delete_person(db, id)).await?;
    Ok("{}")
}

/// The limits that apply to everyone without their own.
pub async fn limits(State(server): State<Arc<Server>>) -> Result<String, Failure> {
    let storage = server.run(quota::default_limit).await?;
    Ok(json!({"storage": storage}).to_string())
}

pub async fn set_limits(
    State(server): State<Arc<Server>>,
    body: String,
) -> Result<&'static str, Failure> {
    let value: Value = serde_json::from_str(&body)
        .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid request.".to_owned()))?;
    let storage = value["storage"].as_i64().ok_or((
        StatusCode::BAD_REQUEST,
        "Choose a storage limit.".to_owned(),
    ))?;
    server
        .run(move |db| quota::set_default_limit(db, storage))
        .await?;
    Ok("{}")
}
