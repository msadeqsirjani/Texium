<p align="center">
  <img src="docs/assets/readme-banner.png" alt="Texium — a workspace for writing, building and collaborating on LaTeX documents" width="100%">
</p>

<h1 align="center">Texium</h1>

<p align="center">
  <strong>Open-source LaTeX editor, collaboration platform and toolchain.</strong><br>
  Write research, compile beautiful PDFs and keep your TeX environment reproducible.
</p>

<p align="center">
  <a href="https://github.com/msadeqsirjani/Texium/actions/workflows/ci.yml"><img src="https://github.com/msadeqsirjani/Texium/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-198754" alt="AGPL-3.0-only license"></a>
  <a href="Cargo.toml"><img src="https://img.shields.io/badge/Rust-1.89%2B-b7410e?logo=rust" alt="Rust 1.89 or later"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-475569" alt="macOS, Linux and Windows">
</p>

<p align="center">
  <a href="#build-and-run">Getting started</a> ·
  <a href="#features">Features</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#server-with-accounts">Self-hosting</a> ·
  <a href="#documentation">Documentation</a>
</p>

---

Texium brings a browser-based LaTeX workspace and a Rust-powered build system
together in a single application. Work locally with your existing TeX Live
installation, distribute projects with pinned dependencies, or host a shared
workspace for your research group. The editor and command-line tools use the
same compilation library and project configuration.

## Features

| Area | Capabilities |
| --- | --- |
| **LaTeX workspace** | Source and visual editing, syntax highlighting, autocomplete, equation editing, tables, file tree and document outline. |
| **PDF preview** | Automatic compilation, side-by-side preview, two-way SyncTeX navigation, diagnostic logs and PDF comparison. |
| **Project organization** | Dashboard, templates, searchable projects, colored tags, archive and Trash, owner-only permanent deletion on the server, ZIP import and export. |
| **Collaboration** | Live multi-user editing, shared cursors, invitations, role-based access, comments and tracked suggestions. |
| **Version history** | Browse, compare, label and restore saved document revisions. |
| **Git workspace** | Import a Git repository, inspect changes, commit, pull and push locally or through owner-managed GitHub projects on the server. |
| **Build toolchain** | pdfLaTeX, XeLaTeX and LuaLaTeX builds with `latexmk`, watch mode and existing TeX Live tools. |
| **Package management** | Project manifests, dependency lockfiles, verified package caching and opt-in automatic installation. |
| **Portable runtimes** | Pinned TeX Live runtimes, offline exports, verification, upgrades and rollback. |

## Screenshots

### Write and preview side by side

The source editor brings your project files, LaTeX source and compiled PDF into
one workspace, with navigation, compile controls and document outline at hand.

<p align="center">
  <img src="docs/assets/editor.png" alt="Texium source editor displaying a research article beside its compiled PDF" width="100%">
</p>

### Visual editing and dark mode

Edit supported LaTeX formatting, equations, tables and figures visually, or switch
back to the source editor at any time. Choose a light, dark or system theme.

<p align="center">
  <img src="docs/assets/visual-editor.png" alt="Texium visual editor rendering headings and mathematical expressions inline" width="100%">
</p>
<p align="center">
  <img src="docs/assets/editor-dark.png" alt="Texium source editor and PDF preview with the dark theme enabled" width="100%">
</p>

### Organize your projects

Find research papers, reports and other LaTeX projects in a searchable dashboard
with tags, stars, templates and project actions.

<p align="center">
  <img src="docs/assets/dashboard.png" alt="Texium project dashboard with example research projects and colored tags" width="100%">
</p>

## Build and run

### Prerequisites

- Rust 1.89 or newer, with Cargo.
- A C toolchain or liblzma development package.
- TeX Live with `latexmk` and at least one of pdfLaTeX, XeLaTeX or LuaLaTeX on your
  `PATH`, or use Texium's portable runtime installer (`curl`, `tar` and Perl required).

### Install from source

```sh
git clone https://github.com/msadeqsirjani/Texium.git
cd Texium
cargo install --path crates/texium --locked
```

The production web editor is embedded in the binary. Node.js is only required
when developing the frontend.

### Start a local workspace

```sh
texium init paper
cd paper
texium doctor
texium serve
```

Open the private URL printed in your terminal to launch the project dashboard.
Create or open a project, edit its LaTeX source and compile a PDF. The local
server binds to `127.0.0.1` and uses a session access key. Keep the URL private,
use trusted documents, and press Ctrl+C to stop the server.

For a portable TeX Live installation, run `texium runtime install` inside your
project before compiling.

### Build from the terminal

```sh
texium build                   # Compile main.tex
texium build --engine xelatex  # Select an engine
texium watch --engine lualatex  # Rebuild as source files change
```

Builds write the PDF, log files and SyncTeX data to `.texium/build/<engine>/`.
Use `Texium.toml` to set a project's default engine.

## Server with accounts

Host Texium for a lab, classroom or research team, with individual accounts,
private projects, shared editing sessions and project permissions.

```sh
texium server start --data /path/to/server-data
```

On first start, Texium prints a setup link for the administrator account.
The server listens on `127.0.0.1:8040` by default. For remote access, configure
an HTTPS reverse proxy and a supported build sandbox according to the
[deployment guide](docs/deployment.md).

- Invite collaborators as editors, reviewers or viewers.
- Edit together with live cursors, comments, suggestions and history.
- Manage users, storage quotas, sign-up policies and optional SMTP email.

See the [server user guide](docs/user-guide.md#server-with-accounts) for account
setup, project imports and sharing workflows.

## Reproducible LaTeX builds

Manage your document's packages as project dependencies.

```sh
texium add mathtools
texium tree
texium build --locked
```

Commit `Texium.toml` and `Texium.lock` to record the package requirements,
resolved revisions and checksums. `texium sync` restores the pinned packages,
and `texium update` refreshes the dependency lock. Set `TEXIUM_OFFLINE=1` to
prevent downloads during builds.

### Portable runtime

```sh
texium runtime install
texium runtime verify
texium export ../paper-kit
```

The runtime lock pins the TeX Live tree used by the project. Export a complete
toolchain and its verified packages for a compatible machine, and use the
[runtime guide](docs/user-guide.md#portable-runtime) to import or upgrade it.

## Command reference

| Command | Description |
| --- | --- |
| `texium init [directory]` | Initialize a LaTeX project. |
| `texium serve` | Start the private local web editor. |
| `texium server start --data DIR` | Start the multi-user server. |
| `texium build [source]` | Compile a LaTeX document. |
| `texium watch [source]` | Recompile when dependencies change. |
| `texium doctor` | Inspect the selected toolchain. |
| `texium add PACKAGE` | Add a project dependency. |
| `texium tree` | Show resolved package dependencies. |
| `texium sync` / `texium update` | Restore or refresh package pins. |
| `texium runtime install` | Install a portable TeX Live runtime. |
| `texium export [directory]` | Export the toolchain and locked dependencies. |

Run `texium --help` for all commands and options.

## Architecture

| Component | Technology and responsibility |
| --- | --- |
| [`texium-core`](crates/texium-core) | Rust library for compilation, runtimes, package resolution and project configuration. |
| [`texium`](crates/texium) | CLI, embedded web service, accounts, server-side persistence and collaboration. |
| [`web`](web) | React and TypeScript interface, CodeMirror 6 editor, KaTeX equation previews and PDF.js rendering. |
| [`tests`](tests) | Integration, compatibility, package stress and runtime verification suites. |

## Development

```sh
cargo build --locked
cargo test --workspace --locked
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
```

For frontend development, use Node.js 22.6 or later.

```sh
npm ci --prefix web
npm run dev --prefix web -- /path/to/project
npm run check --prefix web
```

Rebuild the embedded frontend bundle with `npm run build --prefix web` before
building the Rust binary for distribution. See the
[development guide](docs/user-guide.md#development) for browser testing and the
[compatibility and benchmarks](docs/user-guide.md#compatibility-and-benchmarks)
section for TeX Live integration tests.

## Documentation

| Guide | Contents |
| --- | --- |
| [User guide](docs/user-guide.md) | Detailed editing, compilation, configuration, runtimes and package instructions. |
| [Deployment](docs/deployment.md) | Multi-user hosting, HTTPS, build isolation, email, backups and upgrades. |
| [Accounts and sharing](docs/accounts-and-sharing.md) | Account and permission design specifications. |
| [Live collaboration](docs/live-collaboration.md) | Live editing design and implementation plan. |
| [Collaboration load testing](docs/collaboration-load.md) | Workload, measured latency, reconnection and resource bounds. |
| [Implementation checklist](docs/implementation-checklist.md) | Project scope and development progress. |
| [Upstream components](docs/upstreams.md) | Dependency inventory, licensing and attribution. |

## Contributing

Issues and pull requests are welcome. For bug reports, include your platform,
Texium version, LaTeX engine and a minimal example that reproduces the issue.
See the development commands above to build and test your changes.

## License

Texium is licensed under the [GNU Affero General Public License, version 3](LICENSE)
(AGPL-3.0-only). Parts of the web editor are adapted from
[Overleaf Community Edition](https://github.com/overleaf/overleaf). See [NOTICE](NOTICE)
and the [upstream component review](docs/upstreams.md) for attribution and
licensing details.
