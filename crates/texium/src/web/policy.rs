//! What each route needs, and what each role may do. Role names and their order
//! follow Overleaf (PrivilegeLevels.mjs, AuthorizationManager.mjs).
//! Copyright (c) Overleaf, 2014-2025. AGPL-3.0-only.
use axum::http::Method;

// Local sessions are always Owner. Project members get the other roles.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Role {
    /// A Viewer who joined through a sharing link. As in Overleaf's
    /// `isRestrictedUser`, they see neither comments, history nor members.
    Restricted,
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
    /// Read comments, suggestions, history and members.
    Review,
    /// Write comments.
    Comment,
    /// Change files, suggestions, versions and compiler settings.
    Write,
    /// Rename and share a project.
    Own,
}

impl Role {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Restricted => "restricted",
            Self::Viewer => "viewer",
            Self::Reviewer => "reviewer",
            Self::Editor => "editor",
            Self::Owner => "owner",
        }
    }
    /// The roles that a member can have. Owners are stored with the project.
    pub(super) fn member(name: &str) -> Option<Self> {
        match name {
            "viewer" => Some(Self::Viewer),
            "reviewer" => Some(Self::Reviewer),
            "editor" => Some(Self::Editor),
            _ => None,
        }
    }
}

pub(super) fn allows(role: Role, needed: Capability) -> bool {
    match needed {
        Capability::Asset | Capability::Workspace | Capability::Read => true,
        Capability::Review => role >= Role::Viewer,
        Capability::Comment => role >= Role::Reviewer,
        Capability::Write => role >= Role::Editor,
        Capability::Own => role == Role::Owner,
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
            | "/api/archive"
            | "/api/figures"
            | "/api/live/document"
            | "/api/figure/{index}"
            | "/api/source"
            | "/api/output"
            | "/api/output/{engine}/{name}"
            | "/api/report/{id}"
            | "/api/sync/{id}/view/{line}"
            | "/api/sync/{id}/edit/{page}/{x}/{y}",
        ) => Read,
        (
            "GET",
            "/api/comments"
            | "/api/changes"
            | "/api/review"
            | "/api/history"
            | "/api/history/project"
            | "/api/history/{id}"
            | "/api/history/labels",
        ) => Review,
        ("POST", "/api/live/poll" | "/api/live/cursor" | "/api/live/leave") => Read,
        ("POST", "/api/build") | ("GET" | "DELETE", "/api/build/{id}") => Read,
        ("PUT", "/api/comments") => Comment,
        (
            "PUT",
            "/api/changes" | "/api/source" | "/api/preferences" | "/api/history/{id}/label",
        ) => Write,
        ("PUT" | "POST" | "PATCH" | "DELETE", "/api/files/{*path}") => Write,
        ("POST", "/api/live/push" | "/api/live/write") => Comment,
        ("POST", "/api/live/suggestion") => Write,
        ("GET" | "POST", "/api/git") => Own,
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
        let rights = |role| [Read, Review, Comment, Write, Own].map(|needed| allows(role, needed));
        assert_eq!(rights(Role::Restricted), [true, false, false, false, false]);
        assert_eq!(rights(Role::Viewer), [true, true, false, false, false]);
        assert_eq!(rights(Role::Reviewer), [true, true, true, false, false]);
        assert_eq!(rights(Role::Editor), [true, true, true, true, false]);
        assert_eq!(rights(Role::Owner), [true, true, true, true, true]);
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
