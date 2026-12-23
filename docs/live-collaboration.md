# Plan: live collaboration

Status: L1 to L4 are implemented. Builds on
[accounts and sharing](accounts-and-sharing.md).

The comment portion of D1 maps existing threads through accepted UTF-16
changes on the server, including resolved threads. Deleted selections stay in
the review overview, even when the same quote appears elsewhere. New comments
check the live document's epoch and version before saving. The server derives
tracked insertions and deletions from live changes, stamps the authenticated
author and maps existing suggestions through every accepted update. Replies to
live document and poll requests include current suggestions for readers with
Review access. Accepting or rejecting a suggestion checks the live version and
requires Editor or Owner access. Reviewers are locked in Reviewing mode, and
the server refuses direct edits from them.

Review metadata is written ahead of the delayed source write. A per-file
checkpoint preserves the last saved anchor and suggestion state until the
source is written. If a forced termination loses the pending text, reopening
the project restores its saved review state. Replies and resolutions of
comments survive, and new discussions on the lost text remain available in the
overview. A graceful shutdown still flushes pending source edits.

Changes made while building L1 to L3:

- Edit leases are gone, in L1 already: they stopped the second person from typing.
- "Saved" means that the server has every edit. History, exports, file actions
  and leaving the editor ask the server to write to disk first.
- A change on disk outside the editor still wins: the editor loads it and says so.
- Builds hold the project's writer only while they write live edits and read the
  settings, so edits reach the disk during a build. Builds read whatever the
  server has (`If-Match: *`).
- One `POST /api/live/poll` per tab brings the updates of all its open files,
  project events and cursors. A request per file used up the six connections
  that a browser allows per site. Tabs in the background check in now and then.
- Project events cover the file tree, shared settings, comments, renames and
  role changes.
- A server that stops writes live edits first and refuses new ones. Editors keep
  unsent edits across a restart.
- Cursors show without selections, as in Overleaf. Viewers by link see nobody.
- Live documents nobody uses for 10 minutes leave memory once they are on disk.

## 1. Goal and scope

Let several people edit the same file at the same time and see each other's edits,
cursors and presence within a second, as in Overleaf. This replaces edit leases.

**In scope**

- Real-time editing of text files by several people, in `texium server` and between
  tabs in `texium serve`.
- The server keeps the authoritative text of each open file and writes it to disk.
- Cursors and selections of others, with names and colours. Online people in the header.
- Project events: file tree changes, settings and finished builds reach every open editor.
- Reconnecting after a lost connection without losing edits.
- Reviewer suggestions (tracked changes) made while others edit, kept in the right place.
- Builds that no longer stop saves.

**Out of scope**

- Chat, Git and GitHub, offline editing for longer than a reconnect.
- Several server processes for one data folder.
- Live editing of binary files or file names.

**Assumptions**

| Question | Default |
|---|---|
| Transport | HTTP long-polling. No new Rust crates are needed, and proxies need no WebSocket setup. A later switch to WebSockets keeps the same messages. |
| Client protocol | CodeMirror's `@codemirror/collab` (MIT, by the author of CodeMirror). It must be fetched from npm once, with your approval. |
| How long edits wait on the server before they reach the disk | 2 seconds, as autosave does now. |
| Server restart | Edits not yet on disk are lost only if the process is killed. A clean stop flushes them. |

## 2. Tasks

### A. Server authority

| Task | Touches | Needs |
|---|---|---|
| A1. Apply CodeMirror change sets to text in Rust, with positions in UTF-16 code units. Map positions through change sets. | new `web/live/changes.rs` | |
| A2. A live document per open file: text, version, recent updates with client id and author, and waiting pullers. Created on first use, dropped after 10 minutes without editors. | new `web/live/document.rs`, `Session` in `web/mod.rs` | A1 |
| A3. `POST /api/live/push` (version and updates) and `POST /api/live/poll` (long-poll, 25 seconds). A push for an old version is refused, so the client pulls and rebases. | new `web/live/routes.rs`, `policy.rs`, `server/http.rs` | A2 |
| A4. Write the text to disk 2 seconds after the first unsaved update, through `history::replace` with each author. Flush everything on shutdown. A change on disk outside the editor ends the live document, and editors reload. | `live/document.rs`, `history.rs`, `server/mod.rs` | A2 |
| A5. ∥ Builds compile a copy of the sources, so saves no longer wait for them. | `compile.rs`, `texium-core` | |

### B. Editor

| Task | Touches | Needs |
|---|---|---|
| B1. Add `@codemirror/collab` (after your approval). Connect each open file: push local updates, pull remote ones, rebase. | `web/package.json`, new `web/src/live/connection.ts`, `editor/source.ts` | A3 |
| B2. Remove autosave for live files and the save state "Saved" from local pushes. Keep the unsaved-changes warning for updates the server has not confirmed. | `controller/autosave.ts`, `controller/documents.ts` | B1, A4 |
| B3. Reconnect with back-off. Show Overleaf's "Lost connection" notice with "Try now". Keep local edits and push them after reconnecting. | `live/connection.ts`, new `ui/connection-notice.tsx` | B1 |
| B4. Remove edit leases: `web/leases.rs`, `/api/lease`, `controller/lease.ts`, the lease notice. | those files, `policy.rs` | B1 |

### C. Presence and events

| Task | Touches | Needs |
|---|---|---|
| C1. Cursors and selections travel with pushes, and on their own when nothing changes. The server maps them through later updates and forgets them after 60 seconds. | `live/document.rs`, `live/routes.rs` | A3 |
| C2. ∥ Remote cursors with name labels, in the colours of `ui/user-color.ts`. Ported from Overleaf's cursor highlights. | new `web/src/live/cursors.ts` | C1, B1 |
| C3. ∥ Online people in the editor header, with "who is in which file" on hover, as in Overleaf. | `page/header.tsx`, new `live/online.tsx` | C1 |
| C4. A project event stream on the same long-poll: tree changes, project settings, renamed project, finished builds and role changes. Replaces the "Files changed in another tab" refusal for live editors. | `live/routes.rs`, `files.rs`, `documents.rs`, `controller/editor.ts` | A3 |

### D. Review

| Task | Touches | Needs |
|---|---|---|
| D1. Keep tracked changes and comment anchors on the server, mapped through every update. Clients send range changes with their updates instead of writing `changes.json`. | `live/document.rs`, `changes.rs`, `comments.rs`, `review/` | A2, B1 |
| D2. Reviewers edit in Reviewing mode only: the server accepts their updates only as tracked suggestions. | `policy.rs`, `live/routes.rs`, `review/mode.tsx` | D1 |

### E. Tests and documents

| Task | Touches | Needs |
|---|---|---|
| E1. Rust tests: change sets with emoji and line breaks. A random test where 3 clients edit at once and all reach the same text as the server. | `live/*` | A1–A3 |
| E2. ∥ API test: two clients push at the same version; one is refused, rebases and wins. Pull answers within the timeout. The file on disk matches after the flush. | `tests/server.py` | A4 |
| E3. ∥ Browser test: two people type in one file at once and both see the same text, the other's cursor and name. A cut connection reconnects without lost edits. | new `web/tests/live-tests.ts` | B3, C2 |
| E4. README, deployment guide (proxy timeouts for long-polls), and this plan's status. | `README.md`, `docs/` | all |

## 3. Architecture

```
editor (CodeMirror + collab)                           server (axum)
  local edit ──► POST /api/live/push {version, updates, cursor}
                                       ──► LiveDocument (per file in Session)
                                            version += n, text updated,
                                            ranges and cursors mapped
  rebase ◄── POST /api/live/poll         ◄── waiting pullers woken
                                            debounce 2 s ──► history::replace ──► file
```

- **LiveDocument**: `text`, `version`, a bounded list of recent updates `(changes, client, author)`, cursors by client, tracked changes and comment anchors, `dirty_since`, and a `tokio::sync::Notify` for pullers. Older clients that fall behind the kept updates reload the text.
- **Messages** are JSON: CodeMirror's `ChangeSet.toJSON()` for changes, plus `client` and `cursor`. The server never rebases. It accepts a push only at its current version, which is the `@codemirror/collab` authority model.
- **Permissions**: push needs Comment, with direct edits and suggestion resolution reserved for Write. Pull needs Read, and suggestion metadata needs Review. Project access is checked on every request.
- **Persistence**: the file on disk stays the source of truth between sessions. History and author records keep their current format.
- **Why long-polling**: it works through any proxy, needs no new crate (the offline cache has no WebSocket library), and Overleaf's own client falls back to it.
- **Why `@codemirror/collab`**: it is the protocol made for the editor Texium uses, and it is small. The server side is ours, in Rust.

## 4. Milestones

| Milestone | Tasks | Demonstration | Effort |
|---|---|---|---|
| L1. Shared text | A1–A4, B1, B2, E1, E2 | Two browsers type in one file at once. Both and the file on disk end with the same text. | L |
| L2. Robust | B3, B4, A5, C4 | Cut the network for 20 seconds while typing. Nothing is lost. A new file appears in the other editor at once. | M |
| L3. Presence | C1–C3, E3 | Each person sees the other's named cursor and the online list. | M |
| L4. Review | D1, D2, E4 | A Reviewer suggests a change while an Editor types above it. The suggestion stays on the right words. | M |

## 5. Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Rust and CodeMirror disagree on positions (UTF-16 against UTF-8) and texts drift apart. | Medium | High | Count in UTF-16 in Rust. Each push carries a hash of the expected text at intervals; on a mismatch the client reloads. Random convergence test (E1). |
| Proxies buffer or cut long-polls. | Medium | Medium | Answer within 25 seconds, before common proxy timeouts. The guide sets `proxy_buffering off` for `/api/live/`. |
| Edits are lost when the server is killed between flushes. | Low | Medium | Flush 2 seconds after the first edit, and on SIGTERM. Clients keep unconfirmed updates and push them after reconnecting. |
| Memory grows with many open files. | Low | Medium | Keep at most 1,000 updates per document. Drop idle documents after 10 minutes. |
| An outside change (restore, upload, another tool) conflicts with live text. | Medium | Medium | Compare the disk revision before each flush. On a difference, end the live document and make editors reload, as now. |
| Tracked-change mapping breaks Reviewer suggestions. | Medium | Medium | D1 lands after L1 with its own tests. Until then, Reviewers keep the current read-only mode. |
| Adding an npm package from the network. | Low | Low | One package from the CodeMirror author. Pin the version in `package-lock.json`, with its licence in `web/scripts/licenses.ts`. |
| More requests per user than now. | Medium | Low | One open pull per tab, not per file. Pushes are batched every 100 ms while typing. |

## 6. Acceptance criteria

| Condition | Check |
|---|---|
| Two people typing in one file at once end with the same text in both editors and on disk. | Browser test E3 and API test E2. |
| Three clients making random concurrent edits converge on the server's text. | Rust random test E1, 1,000 rounds. |
| A remote edit appears in the other editor within 1 second on a local network. | Browser test timing. |
| A 20-second outage loses no edits and shows the reconnect notice. | Browser test E3, blocking requests. |
| History versions name every person who edited in them. | API test E2. |
| A Viewer receives updates but cannot push. Removing a member stops their pulls at once. | API test over the policy gate. |
| `texium serve` works as before, and two of its tabs edit one file live. | Existing browser suites and E3 in local mode. |
| Saves continue while a build runs. | API test: push during a slow build. |
