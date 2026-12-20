//! Users, passwords, one-time links and sessions. Every function takes the time,
//! so tests can move the clock. Only hashes of secrets reach the database.
//! Password rules are adapted from Overleaf (AuthenticationManager.mjs).
//! Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
use super::super::{error, Failure};
use argon2::{
    password_hash::{phc::PasswordHash, PasswordHasher, PasswordVerifier},
    Argon2,
};
use axum::http::StatusCode;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

/// Sessions end five days after the last visit, as in Overleaf.
pub const SESSION_SECONDS: i64 = 5 * 24 * 60 * 60;
const RENEW_SECONDS: i64 = 5 * 60;
const MIN_PASSWORD: usize = 8;
const MAX_PASSWORD: usize = 128;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct User {
    pub id: i64,
    pub email: String,
    pub name: String,
    pub admin: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    Setup,
    Activate,
    Reset,
    /// Confirm the email address of someone who signed up themselves.
    Confirm,
}

impl Purpose {
    pub fn name(self) -> &'static str {
        match self {
            Self::Setup => "setup",
            Self::Activate => "activate",
            Self::Reset => "reset",
            Self::Confirm => "confirm",
        }
    }
    fn parse(name: &str) -> Option<Self> {
        [Self::Setup, Self::Activate, Self::Reset, Self::Confirm]
            .into_iter()
            .find(|purpose| purpose.name() == name)
    }
    fn seconds(self) -> i64 {
        match self {
            Self::Setup => 24 * 60 * 60,
            Self::Activate => 7 * 24 * 60 * 60,
            Self::Reset => 60 * 60,
            Self::Confirm => 7 * 24 * 60 * 60,
        }
    }
}

pub struct Link {
    pub purpose: Purpose,
    pub user: Option<User>,
}

pub struct Visit {
    pub user: User,
    /// The session was extended, so the cookie needs a new expiry date.
    pub renewed: bool,
}

fn refuse(message: &str) -> Failure {
    (StatusCode::BAD_REQUEST, message.into())
}
pub fn expired() -> Failure {
    (
        StatusCode::GONE,
        "This link has expired or was already used. Ask for a new one.".into(),
    )
}

pub fn hash_token(token: &str) -> String {
    format!("{:x}", Sha256::digest(token))
}
pub fn new_token() -> Result<String, Failure> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(error)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub fn clean_email(email: &str) -> Result<String, Failure> {
    let email = email.trim().to_lowercase();
    let valid = email.len() <= 254
        && !email.chars().any(|c| c.is_whitespace() || c.is_control())
        && email.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && !domain.is_empty() && !domain.contains('@')
        });
    valid
        .then_some(email)
        .ok_or_else(|| refuse("Enter a valid email address."))
}

pub fn clean_name(name: &str) -> Result<String, Failure> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err(refuse("Enter a name of up to 80 characters."));
    }
    Ok(name.to_owned())
}

pub fn check_password(password: &str, email: &str) -> Result<(), Failure> {
    let length = password.chars().count();
    if length < MIN_PASSWORD {
        return Err(refuse("Password too short, minimum 8."));
    }
    if length > MAX_PASSWORD {
        return Err(refuse("Maximum password length 128 exceeded."));
    }
    if password.chars().any(char::is_control) {
        return Err(refuse("Password contains an invalid character."));
    }
    let lower = password.to_lowercase();
    let local = email.split('@').next().unwrap_or_default();
    if lower.contains(email) || email.contains(&lower) || (local.len() > 3 && lower.contains(local))
    {
        return Err(refuse("Password cannot contain parts of email address."));
    }
    Ok(())
}

pub fn hash_password(password: &str) -> Result<String, Failure> {
    let hash: PasswordHash = Argon2::default()
        .hash_password(password.as_bytes())
        .map_err(error)?;
    Ok(hash.to_string())
}

/// Compare a password with a stored hash. Without a hash this takes the same
/// time and fails, so the answer does not show whether an account exists.
pub fn verify_password(password: &str, stored: Option<&str>) -> bool {
    static DUMMY: OnceLock<String> = OnceLock::new();
    let dummy = DUMMY.get_or_init(|| hash_password("no account uses this").unwrap_or_default());
    let matches = PasswordHash::new(stored.unwrap_or(dummy)).is_ok_and(|hash| {
        Argon2::default()
            .verify_password(password.as_bytes(), &hash)
            .is_ok()
    });
    matches && stored.is_some()
}

pub fn record(db: &Connection, user: Option<i64>, action: &str, now: i64) -> Result<(), Failure> {
    db.execute(
        "INSERT INTO audit (time, user_id, action) VALUES (?1, ?2, ?3)",
        params![now, user, action],
    )
    .map_err(error)?;
    Ok(())
}

pub fn user(row: &rusqlite::Row) -> rusqlite::Result<User> {
    Ok(User {
        id: row.get("id")?,
        email: row.get("email")?,
        name: row.get("name")?,
        admin: row.get("is_admin")?,
    })
}

pub fn has_users(db: &Connection) -> Result<bool, Failure> {
    db.query_row("SELECT EXISTS (SELECT 1 FROM users)", [], |row| row.get(0))
        .map_err(error)
}

/// The user with this email, the password hash and whether the account is suspended.
pub fn find(db: &Connection, email: &str) -> Result<Option<(User, Option<String>, bool)>, Failure> {
    db.query_row("SELECT * FROM users WHERE email = ?1", [email], |row| {
        Ok((user(row)?, row.get("password_hash")?, row.get("suspended")?))
    })
    .optional()
    .map_err(error)
}

/// Make a link token. It replaces older links of the same kind for this user.
pub fn create_link(
    db: &Connection,
    user: Option<i64>,
    purpose: Purpose,
    now: i64,
) -> Result<String, Failure> {
    let token = new_token()?;
    db.execute(
        "DELETE FROM one_time_tokens WHERE expires_at <= ?1 OR (purpose = ?2 AND user_id IS ?3)",
        params![now, purpose.name(), user],
    )
    .map_err(error)?;
    db.execute(
        "INSERT INTO one_time_tokens (token_hash, user_id, purpose, expires_at) VALUES (?1, ?2, ?3, ?4)",
        params![hash_token(&token), user, purpose.name(), now + purpose.seconds()],
    )
    .map_err(error)?;
    Ok(token)
}

pub fn read_link(db: &Connection, token: &str, now: i64) -> Result<Link, Failure> {
    let found: Option<(String, Option<i64>)> = db
        .query_row(
            "SELECT purpose, user_id FROM one_time_tokens WHERE token_hash = ?1 AND expires_at > ?2",
            params![hash_token(token), now],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    let (purpose, id) = found.ok_or_else(expired)?;
    let purpose = Purpose::parse(&purpose).ok_or_else(expired)?;
    let user = match id {
        None => None,
        Some(id) => Some(
            db.query_row(
                "SELECT * FROM users WHERE id = ?1 AND suspended = 0",
                [id],
                user,
            )
            .optional()
            .map_err(error)?
            .ok_or_else(expired)?,
        ),
    };
    Ok(Link { purpose, user })
}

/// Create the first account, an administrator, and use up the setup link.
pub fn set_up(
    db: &mut Connection,
    token: &str,
    email: &str,
    name: &str,
    password_hash: &str,
    now: i64,
) -> Result<i64, Failure> {
    let change = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    if read_link(&change, token, now)?.purpose != Purpose::Setup || has_users(&change)? {
        return Err(expired());
    }
    change
        .execute(
            "INSERT INTO users (email, name, password_hash, is_admin, created_at) VALUES (?1, ?2, ?3, 1, ?4)",
            params![email, name, password_hash, now],
        )
        .map_err(error)?;
    let id = change.last_insert_rowid();
    change
        .execute("DELETE FROM one_time_tokens WHERE purpose = 'setup'", [])
        .map_err(error)?;
    record(&change, Some(id), "set up server", now)?;
    change.commit().map_err(error)?;
    Ok(id)
}

/// Add a user without a password. They choose one through an activation link.
pub fn add_user(db: &Connection, email: &str, name: &str, now: i64) -> Result<i64, Failure> {
    if find(db, email)?.is_some() {
        return Err((
            StatusCode::CONFLICT,
            format!("{email} already has an account."),
        ));
    }
    db.execute(
        "INSERT INTO users (email, name, created_at) VALUES (?1, ?2, ?3)",
        params![email, name, now],
    )
    .map_err(error)?;
    let id = db.last_insert_rowid();
    record(db, Some(id), "add user", now)?;
    Ok(id)
}

/// Set a password through an activation or reset link. All sessions and other
/// links of the user end.
pub fn use_link(
    db: &mut Connection,
    token: &str,
    name: Option<&str>,
    password_hash: &str,
    now: i64,
) -> Result<i64, Failure> {
    let change = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let link = read_link(&change, token, now)?;
    if !matches!(link.purpose, Purpose::Activate | Purpose::Reset) {
        return Err(expired());
    }
    let user = link.user.ok_or_else(expired)?;
    // The link reached its owner, so the address works.
    change
        .execute(
            "UPDATE users SET password_hash = ?1, name = ?2, email_confirmed = 1 WHERE id = ?3",
            params![password_hash, name.unwrap_or(&user.name), user.id],
        )
        .map_err(error)?;
    change
        .execute("DELETE FROM one_time_tokens WHERE user_id = ?1", [user.id])
        .map_err(error)?;
    change
        .execute("DELETE FROM sessions WHERE user_id = ?1", [user.id])
        .map_err(error)?;
    let action = match link.purpose {
        Purpose::Reset => "reset password",
        _ => "activate account",
    };
    record(&change, Some(user.id), action, now)?;
    change.commit().map_err(error)?;
    Ok(user.id)
}

/// Confirm an address with the link that was sent to it.
pub fn confirm_email(db: &Connection, token: &str, now: i64) -> Result<User, Failure> {
    let link = read_link(db, token, now)?;
    let user = link
        .user
        .filter(|_| link.purpose == Purpose::Confirm)
        .ok_or_else(expired)?;
    db.execute(
        "UPDATE users SET email_confirmed = 1 WHERE id = ?1",
        [user.id],
    )
    .map_err(error)?;
    db.execute(
        "DELETE FROM one_time_tokens WHERE user_id = ?1 AND purpose = 'confirm'",
        [user.id],
    )
    .map_err(error)?;
    record(db, Some(user.id), "confirm email", now)?;
    Ok(user)
}

pub fn rename(db: &Connection, id: i64, name: &str) -> Result<(), Failure> {
    db.execute(
        "UPDATE users SET name = ?1 WHERE id = ?2",
        params![name, id],
    )
    .map_err(error)?;
    Ok(())
}

/// Suspend or restore an account. Suspending ends its sessions and links.
pub fn suspend(
    db: &Connection,
    id: i64,
    suspended: bool,
    by: i64,
    now: i64,
) -> Result<(), Failure> {
    db.execute(
        "UPDATE users SET suspended = ?1 WHERE id = ?2",
        params![suspended, id],
    )
    .map_err(error)?;
    if suspended {
        for table in ["sessions", "one_time_tokens"] {
            db.execute(&format!("DELETE FROM {table} WHERE user_id = ?1"), [id])
                .map_err(error)?;
        }
    }
    let action = if suspended { "suspend" } else { "restore" };
    record(db, Some(by), &format!("{action} user {id}"), now)
}

pub fn set_admin(db: &Connection, id: i64, admin: bool, by: i64, now: i64) -> Result<(), Failure> {
    db.execute(
        "UPDATE users SET is_admin = ?1 WHERE id = ?2",
        params![admin, id],
    )
    .map_err(error)?;
    let action = if admin { "make admin" } else { "remove admin" };
    record(db, Some(by), &format!("{action} {id}"), now)
}

/// Change a password and sign out every other session.
pub fn change_password(
    db: &mut Connection,
    id: i64,
    password_hash: &str,
    session: &str,
    now: i64,
) -> Result<(), Failure> {
    let change = db.transaction().map_err(error)?;
    change
        .execute(
            "UPDATE users SET password_hash = ?1 WHERE id = ?2",
            params![password_hash, id],
        )
        .map_err(error)?;
    change
        .execute("DELETE FROM one_time_tokens WHERE user_id = ?1", [id])
        .map_err(error)?;
    end_other_sessions(&change, id, session)?;
    record(&change, Some(id), "change password", now)?;
    change.commit().map_err(error)
}

pub fn start_session(db: &Connection, id: i64, now: i64) -> Result<String, Failure> {
    let token = new_token()?;
    db.execute("DELETE FROM sessions WHERE expires_at <= ?1", [now])
        .map_err(error)?;
    db.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at, last_seen, expires_at) VALUES (?1, ?2, ?3, ?3, ?4)",
        params![hash_token(&token), id, now, now + SESSION_SECONDS],
    )
    .map_err(error)?;
    record(db, Some(id), "sign in", now)?;
    Ok(token)
}

pub fn visit(db: &Connection, token: &str, now: i64) -> Result<Option<Visit>, Failure> {
    let hash = hash_token(token);
    let found = db
        .query_row(
            "SELECT users.*, last_seen FROM sessions JOIN users ON users.id = user_id
             WHERE token_hash = ?1 AND expires_at > ?2 AND suspended = 0",
            params![hash, now],
            |row| Ok((user(row)?, row.get::<_, i64>("last_seen")?)),
        )
        .optional()
        .map_err(error)?;
    let Some((user, seen)) = found else {
        return Ok(None);
    };
    let renewed = now - seen >= RENEW_SECONDS;
    if renewed {
        db.execute(
            "UPDATE sessions SET last_seen = ?1, expires_at = ?2 WHERE token_hash = ?3",
            params![now, now + SESSION_SECONDS, hash],
        )
        .map_err(error)?;
    }
    Ok(Some(Visit { user, renewed }))
}

pub fn end_session(db: &Connection, token: &str) -> Result<(), Failure> {
    db.execute(
        "DELETE FROM sessions WHERE token_hash = ?1",
        [hash_token(token)],
    )
    .map_err(error)?;
    Ok(())
}

pub fn end_other_sessions(db: &Connection, id: i64, token: &str) -> Result<(), Failure> {
    db.execute(
        "DELETE FROM sessions WHERE user_id = ?1 AND token_hash <> ?2",
        params![id, hash_token(token)],
    )
    .map_err(error)?;
    Ok(())
}

/// Start and last visit of the user's other sessions, newest visit first.
pub fn other_sessions(
    db: &Connection,
    id: i64,
    token: &str,
    now: i64,
) -> Result<Vec<(i64, i64)>, Failure> {
    let mut query = db
        .prepare(
            "SELECT created_at, last_seen FROM sessions
             WHERE user_id = ?1 AND token_hash <> ?2 AND expires_at > ?3 ORDER BY last_seen DESC",
        )
        .map_err(error)?;
    let rows = query
        .query_map(params![id, hash_token(token), now], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(error)?;
    rows.collect::<Result<_, _>>().map_err(error)
}

pub fn get_meta(db: &Connection, key: &str) -> Result<Option<String>, Failure> {
    db.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
        row.get(0)
    })
    .optional()
    .map_err(error)
}

pub fn set_meta(db: &Connection, key: &str, value: &str) -> Result<(), Failure> {
    db.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2",
        [key, value],
    )
    .map_err(error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::db::memory;
    use super::*;

    const NOW: i64 = 1_800_000_000;

    fn admin(db: &mut Connection) -> i64 {
        let token = create_link(db, None, Purpose::Setup, NOW).unwrap();
        set_up(db, &token, "ada@example.org", "Ada", "hash", NOW).unwrap()
    }

    #[test]
    fn setup_works_once() {
        let mut db = memory();
        assert!(!has_users(&db).unwrap());
        let old = create_link(&db, None, Purpose::Setup, NOW).unwrap();
        let token = create_link(&db, None, Purpose::Setup, NOW).unwrap();
        // A new link replaces the old one, and links expire.
        assert!(set_up(&mut db, &old, "a@b", "A", "hash", NOW).is_err());
        assert!(set_up(&mut db, &token, "a@b", "A", "hash", NOW + 86_400).is_err());
        let id = set_up(&mut db, &token, "ada@example.org", "Ada", "hash", NOW).unwrap();
        let (user, _, _) = find(&db, "ada@example.org").unwrap().unwrap();
        assert!(user.admin && user.id == id);
        assert!(set_up(&mut db, &token, "eve@example.org", "Eve", "hash", NOW).is_err());
        // Even a fresh setup link is useless once someone has an account.
        let late = create_link(&db, None, Purpose::Setup, NOW).unwrap();
        assert!(set_up(&mut db, &late, "eve@example.org", "Eve", "hash", NOW).is_err());
    }

    #[test]
    fn links_expire_and_end_sessions() {
        let mut db = memory();
        admin(&mut db);
        let id = add_user(&db, "bo@example.org", "Bo", NOW).unwrap();
        assert!(add_user(&db, "bo@example.org", "Bo", NOW).is_err());
        let activate = create_link(&db, Some(id), Purpose::Activate, NOW).unwrap();
        assert_eq!(
            read_link(&db, &activate, NOW).unwrap().purpose,
            Purpose::Activate
        );
        use_link(&mut db, &activate, Some("Bob"), "one", NOW).unwrap();
        assert!(use_link(&mut db, &activate, None, "two", NOW).is_err());
        assert_eq!(find(&db, "bo@example.org").unwrap().unwrap().0.name, "Bob");

        let session = start_session(&db, id, NOW).unwrap();
        let reset = create_link(&db, Some(id), Purpose::Reset, NOW).unwrap();
        assert!(read_link(&db, &reset, NOW + 3600).is_err());
        use_link(&mut db, &reset, None, "three", NOW + 3599).unwrap();
        assert!(visit(&db, &session, NOW + 3599).unwrap().is_none());
        // A link for one user cannot set up the server.
        let reset = create_link(&db, Some(id), Purpose::Reset, NOW).unwrap();
        assert!(set_up(&mut db, &reset, "x@y", "X", "hash", NOW).is_err());
    }

    #[test]
    fn sessions_roll_end_and_respect_suspension() {
        let mut db = memory();
        let id = admin(&mut db);
        let token = start_session(&db, id, NOW).unwrap();
        assert!(!visit(&db, &token, NOW + 299).unwrap().unwrap().renewed);
        assert!(visit(&db, &token, NOW + 300).unwrap().unwrap().renewed);
        let end = NOW + 300 + SESSION_SECONDS;
        assert!(visit(&db, &token, end).unwrap().is_none());
        assert!(visit(&db, &token, end - 1).unwrap().is_some());
        assert!(visit(&db, "guess", NOW).unwrap().is_none());

        let other = start_session(&db, id, NOW).unwrap();
        assert_eq!(other_sessions(&db, id, &token, NOW).unwrap().len(), 1);
        change_password(&mut db, id, "new", &token, NOW).unwrap();
        assert!(visit(&db, &other, NOW).unwrap().is_none());
        assert!(visit(&db, &token, NOW).unwrap().is_some());

        db.execute("UPDATE users SET suspended = 1", []).unwrap();
        assert!(visit(&db, &token, NOW).unwrap().is_none());
    }

    #[test]
    fn secrets_are_stored_as_hashes() {
        let mut db = memory();
        let id = admin(&mut db);
        let session = start_session(&db, id, NOW).unwrap();
        let link = create_link(&db, Some(id), Purpose::Reset, NOW).unwrap();
        for (table, secret) in [("sessions", session), ("one_time_tokens", link)] {
            let stored: String = db
                .query_row(&format!("SELECT token_hash FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_ne!(stored, secret);
            assert_eq!(stored, hash_token(&secret));
        }
        let hash = hash_password("correct horse").unwrap();
        assert!(hash.starts_with("$argon2id$"));
        assert!(verify_password("correct horse", Some(&hash)));
        assert!(!verify_password("wrong horse", Some(&hash)));
        assert!(!verify_password("no account uses this", None));
    }

    #[test]
    fn input_rules() {
        assert_eq!(clean_email(" Ada@Example.ORG ").unwrap(), "ada@example.org");
        for bad in ["", "ada", "@b", "a@", "a@b@c", "a b@c"] {
            assert!(clean_email(bad).is_err(), "{bad}");
        }
        assert!(clean_name("  ").is_err() && clean_name(&"a".repeat(81)).is_err());
        let email = "grace@example.org";
        for bad in [
            "short",
            "grace@example.org1",
            "myGRACEpassword",
            "example.org",
            &"a".repeat(129),
            "with\ncontrol",
        ] {
            assert!(check_password(bad, email).is_err(), "{bad}");
        }
        assert!(check_password("a long enough one", email).is_ok());
        // A short name before the @ does not rule out ordinary passwords.
        assert!(check_password("a long enough one", "a@b.org").is_ok());
    }
}
