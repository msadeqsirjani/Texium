//! Members, invites and sharing links of a project. Behaviour follows Overleaf
//! (CollaboratorsInviteHandler.mjs, CollaboratorsHandler.mjs,
//! OwnershipTransferHandler.mjs and TokenAccessHandler.mjs).
//! Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
use super::super::{error, policy::Role, Failure};
use super::accounts::{self, hash_token, new_token, record, User};
use axum::http::StatusCode;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};

/// Invites last 30 days, as in Overleaf.
pub const INVITE_SECONDS: i64 = 30 * 24 * 60 * 60;

fn missing(what: &str) -> Failure {
    (StatusCode::NOT_FOUND, format!("{what} no longer exists."))
}
fn conflict(message: &str) -> Failure {
    (StatusCode::CONFLICT, message.into())
}
fn invalid_invite() -> Failure {
    (
        StatusCode::GONE,
        "This invite is invalid or has expired. Ask the project owner for a new one.".into(),
    )
}

/// The role of a new member or invite. Sharing links offer only Viewer and Editor.
pub fn parse_role(name: &str) -> Result<Role, Failure> {
    Role::member(name).ok_or((StatusCode::BAD_REQUEST, "Choose a valid role.".into()))
}

fn person(row: &rusqlite::Row, prefix: &str) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, i64>(&*format!("{prefix}id"))?,
        "email": row.get::<_, String>(&*format!("{prefix}email"))?,
        "name": row.get::<_, String>(&*format!("{prefix}name"))?,
    }))
}

/// Who can open a project. Only the owner sees the links. Members who joined
/// through a link are not listed, as in Overleaf.
pub fn describe(db: &Connection, project: &str, owner: bool, now: i64) -> Result<Value, Failure> {
    let (owner_value, link_sharing) = db
        .query_row(
            "SELECT u.id, u.email, u.name, p.link_sharing FROM projects p
             JOIN users u ON u.id = p.owner_id WHERE p.id = ?1",
            [project],
            |row| Ok((person(row, "")?, row.get::<_, bool>(3)?)),
        )
        .map_err(error)?;
    let mut query = db
        .prepare(
            "SELECT u.id, u.email, u.name, m.role FROM members m JOIN users u ON u.id = m.user_id
             WHERE m.project_id = ?1 AND m.source = 'invite' ORDER BY m.joined_at, u.email",
        )
        .map_err(error)?;
    let members = query
        .query_map([project], |row| {
            let mut member = person(row, "")?;
            member["role"] = row.get::<_, String>(3)?.into();
            Ok(member)
        })
        .map_err(error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(error)?;
    let mut query = db
        .prepare(
            "SELECT id, email, role FROM invites WHERE project_id = ?1 AND expires_at > ?2
             ORDER BY created_at, email",
        )
        .map_err(error)?;
    let invites = query
        .query_map(params![project, now], |row| {
            Ok(
                json!({"id": row.get::<_, i64>(0)?, "email": row.get::<_, String>(1)?,
                "role": row.get::<_, String>(2)?}),
            )
        })
        .map_err(error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(error)?;
    let mut answer = json!({
        "owner": owner_value, "members": members, "invites": invites, "linkSharing": link_sharing,
    });
    if owner && link_sharing {
        let mut query = db
            .prepare("SELECT role, token FROM share_links WHERE project_id = ?1")
            .map_err(error)?;
        let links = query
            .query_map([project], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    Value::from(row.get::<_, String>(1)?),
                ))
            })
            .map_err(error)?
            .collect::<Result<serde_json::Map<_, _>, _>>()
            .map_err(error)?;
        answer["links"] = links.into();
    }
    Ok(answer)
}

fn owner_of(db: &Connection, project: &str) -> Result<i64, Failure> {
    db.query_row(
        "SELECT owner_id FROM projects WHERE id = ?1",
        [project],
        |row| row.get(0),
    )
    .map_err(error)
}

/// Invite someone by email. Inviting the same email again sends a new link and
/// takes the new role. Returns the invite and its token.
pub fn invite(
    db: &Connection,
    project: &str,
    sender: &User,
    email: &str,
    role: Role,
    now: i64,
) -> Result<(Value, String), Failure> {
    let email = accounts::clean_email(email)?;
    let owner = owner_of(db, project)?;
    let member: Option<i64> = db
        .query_row(
            "SELECT u.id FROM users u LEFT JOIN members m ON m.user_id = u.id AND m.project_id = ?1
             WHERE u.email = ?2 AND (u.id = ?3 OR m.source = 'invite')",
            params![project, email, owner],
            |row| row.get(0),
        )
        .optional()
        .map_err(error)?;
    match member {
        Some(id) if id == sender.id => return Err(conflict("You can’t invite yourself.")),
        Some(_) => return Err(conflict("This person is already a member of the project.")),
        None => {}
    }
    let token = new_token()?;
    db.execute(
        "INSERT INTO invites (project_id, email, role, token_hash, sender_id, created_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (project_id, email) DO UPDATE SET role = ?3, token_hash = ?4, sender_id = ?5,
            created_at = ?6, expires_at = ?7",
        params![project, email, role.name(), hash_token(&token), sender.id, now, now + INVITE_SECONDS],
    )
    .map_err(error)?;
    let id: i64 = db
        .query_row(
            "SELECT id FROM invites WHERE project_id = ?1 AND email = ?2",
            params![project, email],
            |row| row.get(0),
        )
        .map_err(error)?;
    record(
        db,
        Some(sender.id),
        &format!("invite {email} to {project}"),
        now,
    )?;
    Ok((
        json!({"id": id, "email": email, "role": role.name()}),
        token,
    ))
}

/// Make a new link for an invite. The old link stops working.
pub fn resend(
    db: &Connection,
    project: &str,
    id: i64,
    now: i64,
) -> Result<(String, String), Failure> {
    let token = new_token()?;
    let changed = db
        .execute(
            "UPDATE invites SET token_hash = ?1, expires_at = ?2 WHERE id = ?3 AND project_id = ?4",
            params![hash_token(&token), now + INVITE_SECONDS, id, project],
        )
        .map_err(error)?;
    if changed == 0 {
        return Err(missing("This invite"));
    }
    let email = db
        .query_row("SELECT email FROM invites WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .map_err(error)?;
    Ok((email, token))
}

pub fn revoke(db: &Connection, project: &str, id: i64, by: i64, now: i64) -> Result<(), Failure> {
    let changed = db
        .execute(
            "DELETE FROM invites WHERE id = ?1 AND project_id = ?2",
            params![id, project],
        )
        .map_err(error)?;
    if changed == 0 {
        return Err(missing("This invite"));
    }
    record(
        db,
        Some(by),
        &format!("revoke invite {id} to {project}"),
        now,
    )
}

pub fn set_role(
    db: &Connection,
    project: &str,
    user: i64,
    role: Role,
    by: i64,
    now: i64,
) -> Result<(), Failure> {
    let changed = db
        .execute(
            "UPDATE members SET role = ?1, source = 'invite' WHERE project_id = ?2 AND user_id = ?3",
            params![role.name(), project, user],
        )
        .map_err(error)?;
    if changed == 0 {
        return Err(missing("This member"));
    }
    record(
        db,
        Some(by),
        &format!("make {user} {} of {project}", role.name()),
        now,
    )
}

/// Remove a member, or let someone leave. Their filing of the project goes too.
pub fn remove(db: &Connection, project: &str, user: i64, by: i64, now: i64) -> Result<(), Failure> {
    let changed = db
        .execute(
            "DELETE FROM members WHERE project_id = ?1 AND user_id = ?2",
            params![project, user],
        )
        .map_err(error)?;
    if changed == 0 {
        return Err(missing("This member"));
    }
    db.execute(
        "DELETE FROM user_projects WHERE project_id = ?1 AND user_id = ?2",
        params![project, user],
    )
    .map_err(error)?;
    let action = if user == by {
        "leave".to_owned()
    } else {
        format!("remove {user} from")
    };
    record(db, Some(by), &format!("{action} {project}"), now)
}

/// Give a project to one of its members. The previous owner stays as an Editor.
pub fn transfer(
    db: &mut Connection,
    project: &str,
    to: i64,
    by: i64,
    now: i64,
) -> Result<(), Failure> {
    let change = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let invited: Option<String> = change
        .query_row(
            "SELECT m.role FROM members m JOIN users u ON u.id = m.user_id
             WHERE m.project_id = ?1 AND m.user_id = ?2 AND m.source = 'invite' AND u.suspended = 0",
            params![project, to],
            |row| row.get(0),
        )
        .optional()
        .map_err(error)?;
    if invited.is_none() {
        return Err((
            StatusCode::BAD_REQUEST,
            "The new owner must be an invited member of the project.".into(),
        ));
    }
    let owner = owner_of(&change, project)?;
    change
        .execute(
            "DELETE FROM members WHERE project_id = ?1 AND user_id = ?2",
            params![project, to],
        )
        .map_err(error)?;
    change
        .execute(
            "UPDATE projects SET owner_id = ?1 WHERE id = ?2",
            params![to, project],
        )
        .map_err(error)?;
    change
        .execute(
            "INSERT INTO members (project_id, user_id, role, source, joined_at) VALUES (?1, ?2, 'editor', 'invite', ?3)",
            params![project, owner, now],
        )
        .map_err(error)?;
    record(&change, Some(by), &format!("give {project} to {to}"), now)?;
    change.commit().map_err(error)
}

/// Turn link sharing on or off. The links are made the first time.
pub fn set_link_sharing(
    db: &Connection,
    project: &str,
    on: bool,
    by: i64,
    now: i64,
) -> Result<(), Failure> {
    if on {
        for role in ["viewer", "editor"] {
            db.execute(
                "INSERT INTO share_links (project_id, role, token) VALUES (?1, ?2, ?3)
                 ON CONFLICT DO NOTHING",
                params![project, role, new_token()?],
            )
            .map_err(error)?;
        }
    }
    db.execute(
        "UPDATE projects SET link_sharing = ?1 WHERE id = ?2",
        params![on, project],
    )
    .map_err(error)?;
    let action = if on { "turn on" } else { "turn off" };
    record(
        db,
        Some(by),
        &format!("{action} link sharing of {project}"),
        now,
    )
}

/// Members whose access depends on link sharing being enabled.
pub fn linked_users(db: &Connection, project: &str) -> Result<Vec<i64>, Failure> {
    db.prepare("SELECT user_id FROM members WHERE project_id = ?1 AND source = 'link'")
        .map_err(error)?
        .query_map([project], |row| row.get(0))
        .map_err(error)?
        .collect::<Result<_, _>>()
        .map_err(error)
}

/// Add a member, or raise the role of an existing one. An owner stays owner.
fn join(
    db: &Connection,
    project: &str,
    user: i64,
    role: Role,
    source: &str,
    now: i64,
) -> Result<(), Failure> {
    if owner_of(db, project)? == user {
        return Ok(());
    }
    let current: Option<(String, String)> = db
        .query_row(
            "SELECT role, source FROM members WHERE project_id = ?1 AND user_id = ?2",
            params![project, user],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    let (role, source) = match current {
        None => (role, source),
        Some((held, held_source)) => {
            let held = Role::member(&held).unwrap_or(Role::Viewer);
            let source = if held_source == "invite" {
                "invite"
            } else {
                source
            };
            (held.max(role), source)
        }
    };
    db.execute(
        "INSERT INTO members (project_id, user_id, role, source, joined_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (project_id, user_id) DO UPDATE SET role = ?3, source = ?4",
        params![project, user, role.name(), source, now],
    )
    .map_err(error)?;
    Ok(())
}

fn find_invite(
    db: &Connection,
    condition: &str,
    key: &dyn rusqlite::ToSql,
    now: i64,
) -> Result<(i64, String, Role, Value), Failure> {
    db.query_row(
        &format!(
            "SELECT i.id, i.project_id, i.role, p.name, s.name AS sender, i.email FROM invites i
             JOIN projects p ON p.id = i.project_id JOIN users s ON s.id = i.sender_id
             WHERE {condition} AND i.expires_at > ?2"
        ),
        params![key, now],
        |row| {
            let role: String = row.get(2)?;
            Ok((
                row.get(0)?,
                row.get(1)?,
                Role::member(&role).unwrap_or(Role::Viewer),
                json!({"project": row.get::<_, String>(3)?, "sender": row.get::<_, String>(4)?,
                    "email": row.get::<_, String>(5)?, "role": role}),
            ))
        },
    )
    .optional()
    .map_err(error)?
    .ok_or_else(invalid_invite)
}

/// What an invite link offers, without accepting it.
pub fn view_invite(db: &Connection, token: &str, now: i64) -> Result<Value, Failure> {
    Ok(find_invite(db, "i.token_hash = ?1", &hash_token(token), now)?.3)
}

/// Accept an invite. As in Overleaf, the link works for whoever opens it.
pub fn accept_invite(
    db: &Connection,
    token: &str,
    user: &User,
    now: i64,
) -> Result<String, Failure> {
    let (id, project, role, _) = find_invite(db, "i.token_hash = ?1", &hash_token(token), now)?;
    accept(db, id, &project, role, user, now)
}

/// Accept an invite sent to one's own email, from the project list.
pub fn accept_own(db: &Connection, id: i64, user: &User, now: i64) -> Result<String, Failure> {
    let (id, project, role, found) = find_invite(db, "i.id = ?1", &id, now)?;
    let confirmed: bool = db
        .query_row(
            "SELECT email_confirmed FROM users WHERE id = ?1",
            [user.id],
            |row| row.get(0),
        )
        .map_err(error)?;
    if found["email"] != user.email.as_str() || !confirmed {
        return Err(invalid_invite());
    }
    accept(db, id, &project, role, user, now)
}

fn accept(
    db: &Connection,
    id: i64,
    project: &str,
    role: Role,
    user: &User,
    now: i64,
) -> Result<String, Failure> {
    join(db, project, user.id, role, "invite", now)?;
    db.execute("DELETE FROM invites WHERE id = ?1", [id])
        .map_err(error)?;
    record(
        db,
        Some(user.id),
        &format!("accept invite to {project}"),
        now,
    )?;
    Ok(project.to_owned())
}

/// Invites waiting for this person, for the notices on the project list.
pub fn pending(db: &Connection, user: &User, now: i64) -> Result<Value, Failure> {
    let mut query = db
        .prepare(
            "SELECT i.id, p.name, s.name, i.role FROM invites i JOIN projects p ON p.id = i.project_id
             JOIN users s ON s.id = i.sender_id
             WHERE i.email = ?1 AND i.expires_at > ?2 AND p.owner_id != ?3
                AND (SELECT email_confirmed FROM users WHERE id = ?3)
                AND NOT EXISTS (SELECT 1 FROM members m WHERE m.project_id = i.project_id AND m.user_id = ?3 AND m.source = 'invite')
             ORDER BY i.created_at",
        )
        .map_err(error)?;
    let rows = query
        .query_map(params![user.email, now, user.id], |row| {
            Ok(
                json!({"id": row.get::<_, i64>(0)?, "project": row.get::<_, String>(1)?,
                "sender": row.get::<_, String>(2)?, "role": row.get::<_, String>(3)?}),
            )
        })
        .map_err(error)?;
    Ok(Value::Array(rows.collect::<Result<_, _>>().map_err(error)?))
}

fn find_link(db: &Connection, token: &str) -> Result<(String, Role, Value), Failure> {
    db.query_row(
        "SELECT l.project_id, l.role, p.name, o.name FROM share_links l
         JOIN projects p ON p.id = l.project_id JOIN users o ON o.id = p.owner_id
         WHERE l.token = ?1 AND p.link_sharing = 1",
        [token],
        |row| {
            let role: String = row.get(1)?;
            Ok((
                row.get(0)?,
                Role::member(&role).unwrap_or(Role::Viewer),
                json!({"project": row.get::<_, String>(2)?, "owner": row.get::<_, String>(3)?, "role": role}),
            ))
        },
    )
    .optional()
    .map_err(error)?
    .ok_or((
        StatusCode::NOT_FOUND,
        "This link does not work. Link sharing may be off. Ask the project owner for access.".into(),
    ))
}

pub fn view_link(db: &Connection, token: &str) -> Result<Value, Failure> {
    Ok(find_link(db, token)?.2)
}

pub fn join_link(db: &Connection, token: &str, user: &User, now: i64) -> Result<String, Failure> {
    let (project, role, _) = find_link(db, token)?;
    join(db, &project, user.id, role, "link", now)?;
    record(db, Some(user.id), &format!("join {project} by link"), now)?;
    Ok(project)
}

#[cfg(test)]
mod tests {
    use super::super::{accounts, db::memory, store};
    use super::*;

    fn person(db: &Connection, email: &str) -> User {
        accounts::add_user(db, email, email, 1).unwrap();
        accounts::find(db, email).unwrap().unwrap().0
    }

    fn project(db: &Connection, owner: &User) -> String {
        let id = store::new_id().unwrap();
        db.execute(
            "INSERT INTO projects (id, name, owner_id, created_at) VALUES (?1, 'Paper', ?2, 1)",
            params![id, owner.id],
        )
        .unwrap();
        id
    }

    fn role_of(db: &Connection, id: &str, user: &User) -> Option<Role> {
        store::access(db, id, user.id)
            .unwrap()
            .map(|(_, role)| role)
    }

    #[test]
    fn invites_roles_and_removal() {
        let mut db = memory();
        let (ada, bo, cy) = (
            person(&db, "ada@x"),
            person(&db, "bo@x"),
            person(&db, "cy@x"),
        );
        let id = project(&db, &ada);
        assert!(invite(&db, &id, &ada, "ada@x", Role::Editor, 5).is_err());
        let (_, first) = invite(&db, &id, &ada, "BO@x", Role::Viewer, 5).unwrap();
        let (sent, token) = invite(&db, &id, &ada, "bo@x", Role::Editor, 6).unwrap();
        assert_eq!(sent["role"], "editor");
        assert!(accept_invite(&db, &first, &bo, 7).is_err());
        assert_eq!(view_invite(&db, &token, 7).unwrap()["project"], "Paper");
        assert!(view_invite(&db, &token, 6 + INVITE_SECONDS).is_err());
        assert_eq!(role_of(&db, &id, &bo), None);
        assert_eq!(pending(&db, &bo, 7).unwrap().as_array().unwrap().len(), 1);
        assert_eq!(accept_invite(&db, &token, &bo, 7).unwrap(), id);
        assert!(accept_invite(&db, &token, &bo, 7).is_err());
        assert_eq!(role_of(&db, &id, &bo), Some(Role::Editor));
        assert!(invite(&db, &id, &ada, "bo@x", Role::Viewer, 8).is_err());
        set_role(&db, &id, bo.id, Role::Reviewer, ada.id, 9).unwrap();
        assert_eq!(role_of(&db, &id, &bo), Some(Role::Reviewer));

        // An invite sent to cy can be accepted from cy's project list only.
        let (sent, _) = invite(&db, &id, &ada, "cy@x", Role::Viewer, 9).unwrap();
        let number = sent["id"].as_i64().unwrap();
        assert!(accept_own(&db, number, &bo, 10).is_err());
        accept_own(&db, number, &cy, 10).unwrap();
        assert_eq!(
            describe(&db, &id, true, 10).unwrap()["members"]
                .as_array()
                .unwrap()
                .len(),
            2
        );

        transfer(&mut db, &id, cy.id, ada.id, 11).unwrap();
        assert_eq!(role_of(&db, &id, &cy), Some(Role::Owner));
        assert_eq!(role_of(&db, &id, &ada), Some(Role::Editor));
        assert!(transfer(&mut db, &id, ada.id + 100, cy.id, 11).is_err());
        remove(&db, &id, bo.id, cy.id, 12).unwrap();
        assert_eq!(role_of(&db, &id, &bo), None);
        assert!(remove(&db, &id, bo.id, cy.id, 12).is_err());
    }

    #[test]
    fn links_work_only_while_sharing_is_on() {
        let db = memory();
        let (ada, bo, cy) = (
            person(&db, "ada@x"),
            person(&db, "bo@x"),
            person(&db, "cy@x"),
        );
        let id = project(&db, &ada);
        set_link_sharing(&db, &id, true, ada.id, 1).unwrap();
        let links = describe(&db, &id, true, 1).unwrap()["links"].clone();
        assert!(describe(&db, &id, false, 1).unwrap().get("links").is_none());
        let (view, edit) = (
            links["viewer"].as_str().unwrap(),
            links["editor"].as_str().unwrap(),
        );
        join_link(&db, view, &bo, 2).unwrap();
        assert_eq!(role_of(&db, &id, &bo), Some(Role::Restricted));
        join_link(&db, edit, &bo, 2).unwrap();
        assert_eq!(role_of(&db, &id, &bo), Some(Role::Editor));
        join_link(&db, view, &bo, 2).unwrap();
        assert_eq!(role_of(&db, &id, &bo), Some(Role::Editor));
        join_link(&db, view, &ada, 2).unwrap();
        assert_eq!(role_of(&db, &id, &ada), Some(Role::Owner));
        // Members by invite keep access. Those by link lose it while sharing is off.
        let (_, token) = invite(&db, &id, &ada, "cy@x", Role::Viewer, 3).unwrap();
        accept_invite(&db, &token, &cy, 3).unwrap();
        join_link(&db, view, &cy, 3).unwrap();
        assert_eq!(role_of(&db, &id, &cy), Some(Role::Viewer));
        set_link_sharing(&db, &id, false, ada.id, 4).unwrap();
        assert!(view_link(&db, view).is_err());
        assert_eq!(role_of(&db, &id, &bo), None);
        assert_eq!(role_of(&db, &id, &cy), Some(Role::Viewer));
        assert_eq!(store::list(&db, bo.id).unwrap().len(), 0);
        set_link_sharing(&db, &id, true, ada.id, 5).unwrap();
        assert_eq!(describe(&db, &id, true, 5).unwrap()["links"], links);
        let listed = store::list(&db, bo.id).unwrap();
        assert_eq!(
            (listed[0].role, &listed[0].meta["sharedBy"]),
            (Role::Editor, &json!("ada@x"))
        );
    }
}
