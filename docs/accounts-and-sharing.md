# Plan: accounts and project sharing

Status: all four milestones are done. Builds run in a sandbox (bubblewrap on
Linux, `sandbox-exec` on macOS), so `--trust-users` is needed only on machines
without one. Each person has a storage limit, and rates for builds and new
projects follow Overleaf. Administrators can open sign-up with a link, or to
everyone where builds run in a sandbox. With SMTP, the server emails confirmations,
activations, invites and reset links. The plan is complete.

The later [live collaboration implementation](live-collaboration.md) replaced
edit leases and added tracked suggestions for Reviewers. The milestone notes
below describe the original account and sharing implementation.

Changes made while building milestone 4:

- A lease belongs to a person, not a browser tab. Two tabs of one person rely on
  the existing revision check.
- Builds take one slot per processor and stop after 3 minutes. A build that
  waits more than 3 minutes for a slot is refused.
- The owner may delete any comment. Messages from before accounts have no
  author id, so only the owner deletes them.
- Saves still wait while a build of the same project runs.

Changes made while building milestone 3:

- Sharing links follow Overleaf's two links: one to edit and one to view. Owners
  turn link sharing on and off. Turning it off keeps the links, which work again
  when it is back on. Viewers by link get the `Restricted` role.
- Invite and link pages use the URL fragment, so tokens stay out of server logs.
  Signing in from them returns to the same page.
- Reviewers read and comment. They cannot suggest changes until C3 adds leases.
- Members who joined by link are not listed in the share dialog, as in Overleaf.

Changes made while building milestone 2:

- The admin page is part of the account pages (`web/src/account/admin.tsx`).
- Requests name their project in the `X-Texium-Project` header, as in `texium serve`.
  The server checks the person's role on every request, so a change counts at once.
- Opening a project that one cannot access returns to the project list.
- A second server cannot use the same data folder. `server.lock` prevents it.

Changes made while building milestone 1:

- The server takes command-line options. `config.toml` arrives with SMTP, its first
  setting that does not fit an option.
- `texium server add-user` and `reset-password` print links, so accounts work before
  the admin page exists.
- The password reset page has no request form yet, because it needs email.
- The server has no project routes at all until B1 checks membership.

## 1. Goal and scope

Add `texium server start`, a multi-user server where people sign in, own projects
and share them with roles. `texium serve` stays as it is: one person, loopback
only, no account.

**In scope**

- First-run admin setup, sign-in, sign-out, password change and reset, account
  activation, user administration.
- Project ownership, members, roles, email invites, sharing links, ownership
  transfer and leaving a project.
- Authorization on every API route, in one place.
- Per-user dashboard state, settings and author identity in comments and
  suggestions.
- Safe editing when two members open the same file.

**Out of scope**

- Live collaboration, chat, Git and GitHub. They build on this work.
- A sandbox for LaTeX. See the first risk: without it, only invite people you trust.
- Single sign-on, two-factor sign-in, teams, billing, public projects.

**Assumptions.** Each has a default, so work can start. Changing one changes the tasks
in brackets.

| Question | Default |
|---|---|
| Who will use a server? | A trusted group, such as a lab. Open sign-up waits for the sandbox. [A4, C1] |
| Is there an email server? | Optional. Without SMTP, the admin or owner copies the link. [B3] |
| Where does it run? | One machine, behind a reverse proxy that provides HTTPS. [A1] |
| What can Reviewers do at first? | Read and comment. Suggestions need live collaboration to enforce safely. [B1] |

## 2. Architecture

One binary and one set of project routes serve both modes. Only the source of identity differs.

```
texium serve          session key in URL  ──┐
                                            ├─► Access { user, role } ─► policy ─► handlers ─► project folder
texium server start   session cookie      ──┘          ▲
                                                 SQLite: users, sessions, members
```

### Storage

```
DATA/
  texium.db            users, sessions, members, invites
  config.toml          address, public URL, SMTP, registration mode
  projects/<id>/       same layout as a local project, including .texium/history
```

Documents stay as plain files, so history, builds, SyncTeX and archives keep working
unchanged. Only identity and access go into the database.

| Table | Columns |
|---|---|
| `users` | id, email (unique, lowercase), name, password_hash, is_admin, suspended, created_at |
| `sessions` | token_hash, user_id, created_at, last_seen, expires_at |
| `one_time_tokens` | token_hash, user_id, purpose (`activate`, `reset`), expires_at |
| `projects` | id (random), name, owner_id, created_at, updated_at |
| `members` | project_id, user_id, role, source (`invite`, `link`), joined_at |
| `invites` | id, project_id, email, role, token_hash, sender_id, expires_at |
| `share_links` | project_id, role, token, created_at |
| `user_projects` | project_id, user_id, status, starred, tags, last_opened |
| `user_settings` | user_id, theme, tags, editor settings |
| `audit` | time, actor_id, project_id, action, detail |

### Roles

Names and order follow Overleaf's `PrivilegeLevels`.

| Capability | Viewer | Reviewer | Editor | Owner |
|---|---|---|---|---|
| Read files, compile, download | ✓ | ✓ | ✓ | ✓ |
| Read comments and history | invited only | ✓ | ✓ | ✓ |
| Comment, reply, resolve own threads | | ✓ | ✓ | ✓ |
| Edit, upload, move and delete files; restore; label | | | ✓ | ✓ |
| Change main document and compiler | | | ✓ | ✓ |
| Rename, invite, change roles, links, transfer, delete | | | | ✓ |

A Viewer who joined through a link does not see comments, history or other members,
as in Overleaf's `isRestrictedUser`. An admin manages accounts but does not get
access to other people's projects.

### Policy

`policy.rs` holds one table from method and route to the required capability. The guard
in `auth.rs` resolves the user and role, checks the table and attaches `Access`.
A route missing from the table is refused, and a test fails when a new route has no entry.
The role is read on every request, so removing a member takes effect at once.

A project you cannot read returns 404, not 403, so ids cannot be probed.

### Technology

| Choice | Reason |
|---|---|
| SQLite through `rusqlite` (bundled) | One server, no extra service to run, transactions for invites and transfers. PostgreSQL can replace it if several servers are ever needed. |
| `argon2` (argon2id) | Current password hashing advice, and no 72-character limit as with Overleaf's bcrypt. |
| `lettre`, optional | Sends invites and resets over SMTP. |
| Session cookie: `HttpOnly`, `Secure`, `SameSite=Lax` | Scripts cannot read it. The existing `Origin` check stays as protection against cross-site requests. |
| React pages from Overleaf's share dialog and account pages | The same design, under the licence Texium already uses. |

## 3. Tasks

Run the phases in order. Tasks marked ∥ can run side by side within a phase.

### A. Accounts

| Task | Touches | Needs |
|---|---|---|
| A1. Add `texium server start --data DIR --listen ADDR --url URL`. Read `config.toml`. Refuse a non-loopback address without an HTTPS URL and `--trust-users`. | `args.rs`, new `web/server/mod.rs` | |
| A2. Database layer with numbered migrations and a backup before each migration. | new `web/server/db.rs` | A1 |
| A3. Introduce `Access` and `policy.rs`. Local mode gets the Owner role everywhere. No behaviour change. | `auth.rs`, `mod.rs`, new `policy.rs` | |
| A4. Passwords, sessions, sign-in and sign-out. Limit to 10 attempts per email in 2 minutes and 6 resets per address per minute, as Overleaf does. Reply the same way for unknown emails. | new `web/server/{accounts,sessions,limits}.rs` | A2, A3 |
| A5. First-run setup link printed in the terminal, activation links, password reset. Links work once. | `accounts.rs` | A4 |
| A6. ∥ Sign-in, setup, activation, reset and account pages. Replace the bearer key in the front end with one `session` module that supports both modes. | new `web/src/account/`, `dashboard/api.ts`, `controller/context.ts` | A4 |
| A7. ∥ Admin page: list, invite, suspend, reset and delete users. Suspending ends their sessions. | new `web/src/admin/` | A5 |

### B. Projects and sharing

| Task | Touches | Needs |
|---|---|---|
| B1. Give `Library` a server version: random project ids, folders under `DATA/projects`, lists limited to the user's projects. | `projects/*` | A4 |
| B2. Split stored settings. Stars, tags, archive, trash and editor look become per user. Main document and compile options stay with the project. | `projects/workspace.rs`, `documents.rs`, `workspace.ts`, `use-library.ts` | B1 |
| B3. Members and invites: send, resend, revoke, accept, change role, remove, leave, transfer. Invites last 30 days, as in Overleaf. | new `web/server/sharing.rs` | B1 |
| B4. ∥ Sharing links, one per role, with reset and turn off. A signed-in person who opens one joins with that role. | `sharing.rs` | B3 |
| B5. ∥ Share dialog ported from `share-project-modal`. The current export options move to the **File** and project menus. | new `web/src/share/` | B3 |
| B6. Accept pages for invites and links, and an invites notice on the dashboard. "Shared with you" lists real shares. | `web/src/dashboard/` | B3 |
| B7. `texium server import PATH --owner EMAIL` copies existing local projects. The originals stay untouched. | `args.rs`, `projects/archive.rs` | B1 |

### C. Working together safely

| Task | Touches | Needs |
|---|---|---|
| C1. Build queue: a limit on builds at once, one per project, a time limit, and cancelling only your own build. | `compile.rs` | B1 |
| C2. Stamp comments and suggestions with the signed-in user on the server. Keep old name-only entries readable. Reject edits to other people's messages. | `comments.rs`, `changes.rs`, `web/src/review/` | B3 |
| C3. One editor per file. Opening a file for editing takes a lease, renewed every 10 seconds and free after 30. Others see it read-only with "Alex is editing" and get new text as it saves. | new `web/server/leases.rs`, `controller/autosave.ts` | B3 |
| C4. Record the author of each history version. | `history.rs`, `web/src/history/` | B3 |
| C5. Hide or disable controls the role does not allow. | `web/src/controller/`, `web/src/page/` | B3 |
| C6. Deployment guide: proxy setup, backup, restore, upgrade. | `docs/`, `README.md` | all |

C3 is deliberately simple. Autosave writes whole files, so two people typing in one file
would otherwise lose work. Live collaboration later replaces the lease.

## 4. Milestones

| Milestone | Tasks | Demonstration | Effort |
|---|---|---|---|
| M1. Sign in | A1–A6 | Start a server, create the admin, sign in from another browser, reset a password | L |
| M2. Own projects | A7, B1, B2, B7 | Two users on one server see only their own projects | M |
| M3. Share | B3–B6, C5 | Invite someone as Viewer, change them to Editor, remove them | L |
| M4. Work together | C1–C4, C6 | Two editors in one project, without lost edits | M |

## 5. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| A member's LaTeX reads other projects or server files. `-no-shell-escape` and `-norc` are already set, but TeX can still open files, and LuaLaTeX more freely. | High with untrusted users | Severe | Keep sign-up closed, require `--trust-users`, and say so in the guide. Run builds in a container that sees only one project before opening sign-up. That is the next plan after this one. |
| A route misses its access check. | Medium | Severe | One policy table that refuses unknown routes, plus a test of every route against every role. |
| Two people overwrite each other. | High without C3 | High | Leases, and the existing revision check as a second barrier. |
| `texium serve` breaks while auth changes. | Medium | High | A3 lands alone with all current suites passing. |
| Stolen database exposes access. | Low | High | Store only hashes of sessions, invites and one-time tokens. Sharing links stay readable so owners can copy them, and can be reset. |
| Splitting settings loses local preferences. | Low | Medium | Local mode keeps its files. The split applies to server mode only. |
| Deleting a user orphans projects. | Medium | Medium | Ask for a new owner, or move the projects to trash for 30 days. |

## 6. Acceptance criteria

| Condition | Check |
|---|---|
| `texium serve` behaves as before. | All current browser and server suites pass unchanged. |
| Every route refuses every role below its requirement, and signed-out requests. | Generated test over the policy table, for each role and method. |
| A removed member's next request fails, in an open editor too. | Browser test with two sessions. |
| Project ids of other people return 404. | API test. |
| Passwords are argon2id. Tokens are never stored or logged in readable form, except sharing links. | Inspect the database and log in a test. |
| The 11th sign-in attempt in 2 minutes is refused. | API test. |
| Reset, activation and invite links fail when used twice or expired. | API test with a fake clock. |
| Two editors cannot save over each other. The second gets the file within 30 seconds of the first leaving. | Browser test with two sessions. |
| A restored backup gives the same users, projects and history. | Scripted backup and restore. |
| A cross-site form post is refused. | API test with a foreign `Origin`. |
