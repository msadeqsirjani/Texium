# Texium implementation checklist

**Source** — Mohammad Sadegh Sirjani, *Texium — A Modern, Open-Source,
Rust-Powered LaTeX Ecosystem*, project proposal v1.0, §11. The numbered
milestones follow the proposal. Acceptance tests and the sequence within each
milestone are implementation recommendations. Product details come from
§§4–8. Evaluation and release work follow §§9 and 12–14.

For each change, identify the affected milestone, add a failing test or a
reproducible manual scenario, implement the change, and record the passing
command and platform here. Keep a box open if only a design or CI job exists.

## Phase 1 — Foundation

- [x] Inventory upstream components and review direct dependencies. See [upstreams.md](upstreams.md). Texium uses AGPL-3.0-only.
- [x] Establish the Rust workspace and separate CLI parsing from the reusable core build interface.
- [x] Initialize a document without overwriting existing files. Resolve inputs relative to the entry point.
- [x] Build with pdfLaTeX, XeLaTeX and LuaLaTeX. Separate output by engine and prevent concurrent writers to the same output.
- [x] Pass watch mode to latexmk and propagate errors when the toolchain or output PDF is missing.
- [x] Compare fresh, incremental and edited documents with direct latexmk using text and page images. See `tests/compatibility.py`.

## Phase 2 — LaTeX distribution

The six rows map directly to §11. The verification commands below cover the local implementation.

| Requirement | Implementation | Acceptance evidence |
| --- | --- | --- |
| 2.1 Repository access | packages/repository.rs and remote.rs | Read local and HTTPS indexes, validate archives, reject insecure sources and honor offline mode. |
| 2.2 Dependency resolution | packages/mod.rs, native.rs and collection.rs | Inspect a dependency tree, resolve shared and cyclic requirements, diagnose unresolved edges and verify native revisions. |
| 2.3 Installation and caching | packages/cache.rs | Stage and hash inputs, reuse a shared cache across three projects, disconnect the source and reject tampering. |
| 2.4 Manifests and locks | Texium.toml, Texium.lock and Texium.runtime.lock | Preserve user settings, reject stale pins, keep locked builds read-only with respect to pins and allow explicit updates. |
| 2.5 Environment management | packages/environment.rs and runtime/ | Select a project engine, isolate input lookup, migrate a tree, verify snapshots and compile offline from a relocated export. |
| 2.6 Legacy commands | crates/texium/src/legacy.rs | Forward arguments and status, avoid recursive shims, select the correct format trees and run installed tools. |

Core paths in this table are relative to `crates/texium-core/src/`.


### Manifest, resolution and installation

- [x] Read direct package names and repository settings from Texium.toml. Validate engine and boolean options.
- [x] Add packages, display direct and transitive dependencies, and refresh revision and checksum pins through update.
- [x] Resolve cycles and shared dependencies once. Fail on a missing dependency before installing files and report the path to the missing node.
- [x] Accept local TeX Live records and verified HTTPS archives. Reject insecure repository URLs and preserve the prior pins after failed updates.
- [x] Handle older lock formats. Require explicit updates to expose newer resources from older pins.
- [x] Pin installed native tools and companion files. Check nested collection membership and revisions. Reject collection dependencies in isolated mode.
- [x] Index TeX, bibliography, font and Lua inputs. Scope Japanese, development and engine-specific trees to the requested program.

Implementation lives in `crates/texium-core/src/packages/`. Add regression cases in
`crates/texium/tests/cli.rs` when introducing a new resource or lock version.

### Reproducible builds

- [x] Read the default engine beside the entry point, allow a CLI override and fall back to pdfLaTeX.
- [x] Reject missing, malformed or stale project pins. For locked builds and watch sessions, leave the manifest and lock unchanged on missing inputs.
- [x] In ordinary builds, retry a missing style or class only with opt-in automatic installation and a unique owner.
- [x] Restore a new project from the shared cache offline. Reject corrupt package data before publishing it.
- [x] Verify simultaneous installs, offline recovery and concurrent changes to one manifest. The local stress test used 512 packages and three projects.
- [x] Compare an academic paper, report, slides and Unicode article with direct latexmk. Check page markers, extracted text, pixel hashes, input provenance and unchanged pins.
- [x] Exercise restoration directly through build --locked in the Linux CI job definition. The local run with a temporary index passed all 11 document and engine combinations.

### Legacy commands and migration

- [x] Forward tool arguments and exit status through direct commands and Unix shims. Remove recursive shim paths before launching child processes.
- [x] Scope stable, plain, Japanese and development formats. Route BibTeX, Biber, MakeIndex, latexmk and kpsewhich through the project environment.
- [x] Support `texium migrate --from texlive` (§8). Copy a compatible local installation, preserve existing pins on mismatch and verify the snapshot independently of later source changes.

### Portable toolchain

- [x] Install or import a platform-specific runtime, record a tree digest and verify it after relocation.
- [x] Cover upgrade, rollback, damaged-tree repair and mismatched platform rejection in runtime tests.
- [x] Export the CLI, pinned toolchain, project settings and verified package data. Keep document sources separate.
- [x] Move the export, disconnect the old path, build offline using the exported executable on all three engines, verify package and format origins, and rehash the runtime.

### Local verification record

On 2026-12-18, macOS passed 33 regular Rust tests, the separate package
audit, three Python unit tests, formatting, Clippy and the release build.
System TeX Live 2025 produced matching output for fresh, unchanged and edited
documents on all three engines. The moved TeX Live 2026 kit used its own
formats and cached amsmath, then passed runtime verification. A legacy latex
run produced a DVI and MakeIndex produced an index. The migration regression
uses a synthetic single-platform tree. The remote test substitutes a temporary
curl executable to exercise index decoding, invalid and valid package archives
and offline recovery without depending on live mirror availability.

## Verification commands

Run from the repository root with the Rust toolchain, Python, TeX Live and
Poppler available. On Windows use the executable with its .exe suffix.

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo build --release --locked
python3 -m unittest discover -s tests
# Unix only, requires /bin/sh and /bin/cat
python3 tests/repository.py --texium target/release/texium
python3 tests/package_stress.py --texium target/release/texium --packages 512 --workers 3
python3 tests/compatibility.py --texium target/release/texium
python3 tests/documents.py --texium target/release/texium --local-inputs
```

With an installed TeX Live package database, also run the following.

```sh
cargo test --release -p texium-core --locked audit_local_dependency_graph -- --ignored --nocapture
python3 tests/documents.py --texium target/release/texium
```

Read the audit totals even when the command succeeds. The local baseline was
4,108 complete graphs, zero blocked and 668 records without supported inputs.
A complete graph does not guarantee that a document compiles.

For a portable test, pass a clean runtime tree to `tests/runtime.py` using
`--runtime PATH` and `--texium target/release/texium`. Replace `--runtime PATH`
with `--install` to test a fresh network installation.

## Phase 3 — Web application

### Local editor

- [x] Open a React project dashboard with search, sorting, stars, tags, bulk archive, trash and restore.
- [x] Keep selection controls visible while scrolling and support mixed tag assignments, search, keyboard navigation and cancellation.
- [x] List recent local projects and create blank documents, research articles and reports.
- [x] Round-trip a multi-file project through ZIP export and import. Check invalid archives and project isolation.

- [x] Manage project sources, folders and uploaded assets in the React sidebar.
- [x] Protect unsaved tabs on close and retain undo history when reopened.
- [x] Toggle inline formatting, render nested single-line styles and insert list environments.
- [x] Generate tables and figures from the editor. Exercise compilation with local TeX.
- [x] Edit Texium-generated tables and figures in Visual Editor. Preview local images and first-page PDF figures, handle missing files and undo changes.
- [x] Navigate the six editor menus and nested commands by pointer, keyboard and touch. Test document exports, TeXcount, layout changes, project copy, display name changes and figure imports.
- [x] Exercise dialogs, toolbar alignment, and file operations with the browser suite in `web/tests/tests.ts`.

- [x] Start a private loopback session with `texium serve`. Require the session key for project APIs and reject foreign origins and unexpected hosts.
- [x] Load and atomically save main.tex. Reject stale revisions, unsupported engines and oversized input. Exercise the HTTP API with `python3 tests/web.py --texium target/release/texium`.
- [x] Build locally through texium-core, preview and download the PDF, and retain the last successful preview on failure. Verified editing, compilation and failure handling in headless Chrome on macOS.
- [x] Edit included sources and bibliography files using CodeMirror 6, browse the outline and navigate PDF.js previews.
- [x] Fold sections and environments, match brackets and offer optional bracket pairing.
- [x] Preview inline and display math locally, edit formulas in Visual Editor and undo equation changes.
- [x] Suggest LaTeX commands, environments, citation keys, labels and project paths. Include unsaved changes from other tabs.
- [x] Jump to project files, sections, labels and bibliography keys. Open a compiler error at its reported source line.
- [x] Retain source versions locally, compare lines and restore a version as an undoable edit.
- [x] Offer optional live compilation and compare the two most recent successful PDFs by page.
- [x] Save editor and compiler preferences per project, search across open and indexed files, and filter build logs and diagnostics.
- [x] Add cancellation and recovery for interrupted editor builds.
- [x] Navigate between source lines and PDF positions in the local web editor with SyncTeX, including files loaded with `\input`.
- [x] Select a top-level main document, compile in draft mode or past errors, and list, download or clear build output. Reject output paths outside `.texium/build/<engine>` and clearing during a build.
- [x] Mark compiler errors in the editor gutter. Check environments, braces and math delimiters while typing, with an off switch for macro-heavy sources.
- [x] Offer browser spell checking, Vim and Emacs keybindings and editor font choices. Persist them per project.
- [x] Move files and folders by drag and drop. Upload files dropped from the system into a folder.

On 2026-12-19, macOS passed `python3 tests/web.py --texium target/release/texium`
(including the compile options session), `node editor-options-tests.mjs` in
`web/` with `TEXIUM=../target/release/texium`, the four earlier browser suites,
and the Rust format, Clippy and test checks. The code check reported nothing
for the six test fixtures and flagged 17 of the first 300 TeX Live 2025
latex documentation sources,
which rely on custom verbatim environments or macros that open environments.

On 2026-12-19, the editor and dashboard were aligned with the current hosted
LaTeX editor design: colour tokens, the default source theme, settings lists,
rail and file tree sizes, the logs pane and the dashboard sidebar. macOS
passed the five browser suites in `web/` and `python3 tests/web.py` with the
release binary.
The same day, comments moved to a review panel docked beside the source with
line-aligned threads, replies, edits, resolution, an overview and resolved
threads. Version history now shows each saved version with its additions and
deletions highlighted. All five browser suites passed again.
Icons now come from Material Symbols Rounded (filled, weight 400), generated
by `web/scripts/material.ts` from `web/icons.json`. All five browser suites passed.

### Web services and deployment

- [ ] Evaluate Overleaf Community Edition at a pinned revision. Map dependencies, AGPL obligations and source delivery before selecting reusable components.
- [x] Define the Rust compilation service around texium-core. Model queued, running, failed, cancelled and completed jobs. Test cancellation and cleanup after a crashed worker.
- [x] Add project CRUD, file trees, templates, bibliography files and archive import/export. Round-trip a multi-file paper and reject archive paths outside the project.
- [x] Integrate the source editor and PDF viewer. Link diagnostics to source locations and keep the last successful preview visible after a failed edit.
- [ ] Extend `texium serve` with remote submission with explicit user selection, status streaming and artifact retrieval. Compare the same locked paper across both adapters.
- [x] Implement `texium server start`, authenticated project access, storage and job scheduling. See the [plan](accounts-and-sharing.md). Test authorization at every file and artifact boundary.
- [ ] Before accepting untrusted documents, isolate workers and enforce CPU, memory, time, filesystem and network limits. Test denied access, quotas and cleanup. Local TeX input isolation alone is insufficient.
- [ ] Package a self-hosted deployment with Docker, persistent storage, health checks, metrics, backups and a rehearsed restore.

On 2026-12-22, macOS verified the compilation job lifecycle with
`python3 tests/server_builds.py --texium target/debug/texium`. One worker slot
exercised queued and running states, immediate queued cancellation, connection
loss during a build, a compiler killed with a surviving child, discarded
incomplete PDFs, forced retry, timeout and slot reuse, and graceful shutdown.
The regular workspace Rust tests, Clippy, real-TeX local and server HTTP suites,
and Chrome editor-options and account suites also passed. The deployment guide
records the configurable slots and timeout and the authenticated job status API.

On 2026-12-22, `python3 tests/server_projects.py --texium target/debug/texium`
passed on macOS with real TeX Live tools. The test imported a multi-file paper,
rejected traversal, absolute paths, symbolic links and private ZIP entries,
round-tripped its sources and bibliography, compiled with BibTeX, renamed the
project, restored it from Trash, and permanently deleted it as its owner.
Guests and collaborators were refused deletion. Outstanding live polls and
autosaves drained before filesystem removal, project access and storage usage
were revoked, and restart completed cleanup after a simulated committed
deletion. The account browser suite exercised permanent deletion confirmation;
the build lifecycle fixture rejected deletion while compiling. The bibliography
case exposed an inherited `PWD` pointing outside the server's sandbox. The
compiler now gives directory-changing TeX tools its actual project working
directory while retaining the existing sandbox isolation. The GitHub fixture
verified deletion of the private Git database. The complete server HTTP suite,
local dashboard browser suite, 73 regular Rust tests, and Clippy also passed.

On 2026-12-22, the Chrome editor-options and account tests exercised real LaTeX
build failures in local and shared projects. Automatically opened logs appeared
alongside the previous PDF, the download remained available, and diagnostic links
and source annotations selected the correct file even with duplicate filenames
in different directories. Successful recompilation replaced the preview and
cleared the stale-preview notice. Server report history retained the failed job's
log across a subsequent build, as verified by `tests/server_builds.py`. All 75
regular Rust tests passed, including diagnostic path resolution and bounded
report retention. TypeScript checks, the web build, Clippy, and both local
and shared-server HTTP regression suites passed.

## Phase 4 — Collaboration

- [ ] Evaluate Yrs/Yjs using simultaneous edits, dropped connections and offline changes. Require convergence after reconnect and restart.
- [x] Add project invitations, sharing links and role checks. Verify revocation for live sessions and cached artifacts.
- [x] Persist per-file version history and named revisions. Restore an older version without losing subsequent history.
- [x] Store local review discussions with quotes, replies, resolution and deletion. Round-trip discussions through a separate review ZIP.
- [x] Anchor comments and discussions to source ranges. Map threads through live UTF-16 edits, preserve resolved threads, keep deleted selections in the overview and reject stale comment versions.
- [x] Track proposed edits with author attribution, acceptance and rejection. Map suggestions through concurrent changes, restrict Reviewers to tracked edits, and recover review ranges after a forced stop.
- [x] Integrate Git and GitHub import, pull and push with scoped credentials. Surface merge conflicts without discarding unsaved work.
  - [x] Trusted local workspace: HTTPS and local repository imports, status, commit, pull, push, merge conflict display and preservation of pending edits in other tabs. Use the host's configured Git credential helper.
  - [x] Multi-user server: per-user repository-scoped credentials, remote restrictions and authorization tests.
- [x] Load-test concurrent projects and collaborators. Report latency, reconnect time and resource limits without gating features by subscription. See [collaboration load testing](collaboration-load.md).

On 2026-12-21, macOS verified server-owned comment anchors with
`cargo test --workspace --locked`, `cargo test -p texium web::live`,
`python3 tests/server.py --texium target/debug/texium` and the Chrome live,
review and account suites (`npm run test:live --prefix web`,
`npm run test:review --prefix web`, `npm run test:account --prefix web`). The
regression covers duplicate quoted passages, emoji, boundary insertions,
deleted selections, stale comment versions and simultaneous editing.

On 2026-12-22, macOS verified the L4 review workflow with the workspace Rust
tests, Clippy, TypeScript checks, server and local web HTTP suites, and the
Chrome live, editor-options and account suites. Reviewers submit suggestions
while an Editor changes the source, both receive the same attributed ranges,
and only Editors or Owners resolve them. A real forced server termination
before the delayed write recovered saved ranges and retained comment threads.

On 2026-12-22, the local Git workflow passed `npm run test:git --prefix web`
against a disposable bare remote on macOS. The browser test imported a project,
committed and pushed saved edits, pulled upstream changes into two open editors,
preserved unsent text in an upstream-deleted file, and resolved a real merge
conflict.

The server GitHub implementation also passed
`python3 tests/server_git.py --texium target/debug/texium` on macOS. The test
uses real Git commits and a disposable bare repository with a fixture-only
transport rewrite. It exercises the actual credential helper for the selected
repository and refuses credentials for other hosts and repositories. It covers
invalid URLs, failed authentication, guest and collaborator authorization,
private Git databases outside the editable tree, account-attributed commits,
pull, push and conflict resolution. Live GitHub authentication has not been
exercised. The full server API and Chrome account suites, 72 regular Rust
workspace tests, Clippy and the TypeScript check passed. CI runs the server Git
fixture alongside the existing HTTP suite.

On 2026-12-22, the expanded macOS server API suite verified project and account
revocation during outstanding requests. Turning off link sharing denied an
already waiting poll, existing reports, output files and ZIP downloads. Ending
another login denied a waiting poll even when a later project event woke it.
Removing a collaborator denied their waiting poll and build response and
cancelled their active compiler job. The suite exercised unauthorized requests
at every project file and artifact route and confirmed the owner retained
access. `npm run test:live --prefix web` passed concurrent editing, reconnect
and forced restart recovery with the response authorization checks enabled.
The Chrome account suite, GitHub fixture, regular Rust tests and Clippy passed
again. A repeated 48-connection workload converged with slower observed
confirmation timings on the heavily loaded host; the measurements and
comparison limitations are recorded in [collaboration-load.md](collaboration-load.md).

The [collaboration load workload](collaboration-load.md) completed with 16 and
48 authenticated editing connections, including 2,880 edits across eight
projects, an interrupted connection and on-disk convergence. It exposed an
in-flight push/rebase race, fixed and covered by a controlled test in
`web/tests/live-tests.ts`.

## Phase 5 — Desktop application

- [ ] Prototype Texium Studio using a lightweight desktop shell. Measure startup time, idle memory and package size on all three platforms.
- [ ] Integrate TexLab for highlighting, completion, navigation and live diagnostics. Exercise multi-file documents and malformed sources.
- [ ] Implement file management, math editing, citation insertion, bibliography management and Git operations.
- [ ] Provide a PDF preview with forward and inverse SyncTeX navigation. Verify jumps into included files.
- [ ] Build and edit offline with the same CLI pins. Queue changes across app restarts and reconcile with the web project after reconnect.
- [ ] Ship tested Windows, macOS and Linux installers with upgrade, rollback and uninstall checks.

## Phase 6 — Ecosystem expansion

- [ ] Define an independent Refium integration for metadata verification, citation insertion, PDF libraries, citation tracking and bibliography synchronization. Round-trip BibTeX and BibLaTeX.
- [ ] Add institutional identity integration, administrative controls, quotas and deployment templates. Exercise tenant separation, backup and recovery.
- [ ] Profile retrieval, cache duplication, compilation memory and queue fairness. Compare changes against the benchmark baseline below.
- [ ] Prototype selected Rust typesetting components behind an adapter. Compare correctness, maintainability and resource use with existing engines before switching defaults.
- [ ] Version APIs and extension interfaces, publish examples and establish compatibility tests and deprecation rules.

## Evaluation and release follow-up

- [ ] Record machine, OS, engine versions, corpus, cache state and repeated timings. Compare equivalent configurations and retain raw measurements alongside medians.
- [ ] Track the bootstrap target below 20 MB separately from engine and package bytes. Measure the proposed 3–5× package speedup and 70–90% footprint reduction against named baselines before making claims.
- [ ] Track idle memory, incremental work, collaboration latency, cache reuse and reproducibility. Retain per-page comparisons and investigate output differences before accepting speed gains.
- [ ] Document which runtime files are pinned and which system resources remain external. Exercise missing fonts, cache eviction and clean offline transfer for each supported platform.
- [ ] Maintain local and self-hosted workflows. Document hosting cost controls, abuse prevention, funding options and contribution paths without imposing software feature tiers.


- [ ] Record the tested revision and run links for Linux, macOS and Windows Rust checks, plus Linux PDF comparisons.
- [ ] Run the manual portable workflow on each OS. Record installer, tool versions, architecture and the result of the moved-kit build. Investigate any failures before claiming platform support.
- [ ] Before distributing a bundle, generate the exact component inventory with `tools/inventory.py`, and complete the review in [upstreams.md](upstreams.md).
