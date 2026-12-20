//! What each route needs, and what each role may do. Role names and their order
//! follow Overleaf (PrivilegeLevels.mjs, AuthorizationManager.mjs).
//! Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
use axum::http::Method;

// Local sessions are always Owner. Project members get the other roles.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Role {
    Viewer,
    Reviewer,
    Editor,
    Owner,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Capability {
    /// Pages, scripts and styles, which hold no project data.
    Asset,
    /// The list of projects and the settings shared by them.
    Workspace,
    /// Read, compile and download a project.
    Read,
    /// Write comments.
    Comment,
    /// Change files, suggestions, versions and compiler settings.
    Write,
}

pub(super) fn allows(role: Role, needed: Capability) -> bool {
    match needed {
        Capability::Asset | Capability::Workspace | Capability::Read => true,
        Capability::Comment => role >= Role::Reviewer,
        Capability::Write => role >= Role::Editor,
    }
}

/// The capability a project route needs. A route without an entry is refused.
pub(super) fn required(method: &Method, route: &str) -> Option<Capability> {
    use Capability::*;
    let needed = match (method.as_str(), route) {
        ("GET" | "HEAD", "/" | "/{asset}") => Asset,
        ("GET", "/api/projects" | "/api/projects/settings") => Workspace,
        ("POST", "/api/projects" | "/api/projects/{template}/{name}") => Workspace,
        ("PUT", "/api/projects/theme" | "/api/projects/settings" | "/api/projects/{id}") => {
            Workspace
        }
        (
            "GET",
            "/api/project"
            | "/api/document/{format}"
            | "/api/comments"
            | "/api/changes"
            | "/api/review"
            | "/api/archive"
            | "/api/history"
            | "/api/history/project"
            | "/api/history/{id}"
            | "/api/history/labels"
            | "/api/figures"
            | "/api/figure/{index}"
            | "/api/source"
            | "/api/output"
            | "/api/output/{engine}/{name}"
            | "/api/report/{id}"
            | "/api/sync/{id}/view/{line}"
            | "/api/sync/{id}/edit/{page}/{x}/{y}",
        ) => Read,
        ("POST", "/api/build") | ("DELETE", "/api/build/{id}") => Read,
        ("PUT", "/api/comments") => Comment,
        (
            "PUT",
            "/api/changes" | "/api/source" | "/api/preferences" | "/api/history/{id}/label",
        ) => Write,
        ("PUT" | "POST" | "PATCH" | "DELETE", "/api/files/{*path}") => Write,
        ("DELETE", "/api/output") => Write,
        _ => return None,
    };
    Some(needed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roles_gain_rights_in_order() {
        use Capability::*;
        let rights = |role| [Read, Comment, Write].map(|needed| allows(role, needed));
        assert_eq!(rights(Role::Viewer), [true, false, false]);
        assert_eq!(rights(Role::Reviewer), [true, true, false]);
        assert_eq!(rights(Role::Editor), [true, true, true]);
        assert_eq!(rights(Role::Owner), [true, true, true]);
    }

    #[test]
    fn unlisted_routes_have_no_capability() {
        assert_eq!(required(&Method::GET, "/api/secret"), None);
        assert_eq!(required(&Method::DELETE, "/api/source"), None);
        assert_eq!(required(&Method::PUT, "/"), None);
        assert_eq!(
            required(&Method::PUT, "/api/source"),
            Some(Capability::Write)
        );
    }
}
