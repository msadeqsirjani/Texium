# Upstream review

The CLI runs the selected TeX toolchain as child processes. Phase 2 adds
`toml_edit` for manifests, `serde` and `serde_json` for lockfiles, `sha2` for
checksums, `tempfile` for staged writes, `tar` and `xz2` for TeX Live archives,
and `anyhow` for package diagnostics. Remote access invokes the host's `curl`.
The XZ reader uses `lzma-sys`. Include the linked liblzma build in release
dependency reviews.
The local editor uses the Rust `zip` crate with Deflate support for project archives.
It uses Axum and Tokio (MIT) for HTTP and asynchronous
execution. It uses getrandom (MIT OR Apache-2.0) for session keys and
reuses sha2 and tempfile for revision checks and staged writes. The server with accounts uses `rusqlite` (MIT), which bundles
SQLite (public domain), and `argon2` (MIT OR Apache-2.0) for password hashes. The CLI embeds PDF.js 4.10.38 and
selected Material Symbols Rounded icons (Apache-2.0) from `@material-symbols/svg-400`. Their licenses
are in `crates/texium/src/web/vendor/`. `web/scripts/material.ts` builds the icons listed in `web/icons.json` from glyphs
that `web/scripts/symbols.py` extracts from the Material Symbols Rounded variable font. The project
dashboard also uses selected Phosphor icons (MIT) from `@phosphor-icons/core`.
The dashboard also embeds React, React DOM, Scheduler, jsdiff
and CodeMirror 6 with the stex stream parser and Lezer highlighting.
The editor bundles the CodeMirror lint and search packages and the Replit
Vim and Emacs keymaps (`@replit/codemirror-vim`, `@replit/codemirror-emacs`), all MIT.
KaTeX (MIT) generates MathML locally for equation previews.
The project dashboard embeds the Latin subset of Noto Sans from
`@fontsource-variable/noto-sans` under the SIL Open Font License.
Texium invokes the host's TeXcount for word counts, Pandoc for document
conversion and latexpand for multi-file conversions. The editor menu
grouping follows the [Overleaf toolbar menu definitions](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/ide-react/components/toolbar/menu-bar.tsx).
See `web/package-lock.json` for the resolved versions and
`crates/texium/src/web/dist/dashboard.js.LEGAL.txt` for the bundled notices and licenses. Include the server dependencies in CLI inventories.
The locked transitive graph includes `unicode-ident`, which also declares
Unicode-3.0. Texium itself is licensed under AGPL-3.0-only. Cargo publishing
stays disabled. The project cache contains local copies of TeX inputs
and is excluded from version control.

Local verification covered system TeX Live 2025 with latexmk 4.86a and
portable TeX Live 2026 with latexmk 4.90 on macOS. The portable installer
uses the upstream installation script and package manager. Runtime exports
include TeX Live binaries, fonts, and package files. Review their individual
licenses and the source availability requirements for the selected release
before redistribution. [TeX Live installer](https://github.com/TeX-Live/installer/blob/master/install-tl)

The Python
comparison harness uses the standard library and invokes Poppler's
`pdftotext` and `pdftoppm` as external test tools (26.02.0 on the test host).
Run `cargo tree --workspace --locked` to inspect the Rust dependency graph
and `texium doctor` to identify local engine versions.

| Upstream | Role and review status |
|---|---|
| TeX Live | Supplies the tested pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, and packages. Its copying conditions describe component-specific licensing. Audit exact files and versions before distributing an engine or package bundle. [TeX Live copying conditions](https://www.tug.org/texlive/LICENSE.TL) |
| latexmk | Build and watch subprocess. CTAN identifies its license as GPL v2. Review the selected release if Texium starts shipping it. [CTAN package record](https://ctan.org/pkg/latexmk) |
| MiKTeX | Distribution and package-management reference. Its repository has a component-level copying inventory. Compatibility remains to be tested. [MiKTeX copying inventory](https://github.com/MiKTeX/miktex/blob/next/COPYING.md) |
| Tectonic | Potential engine or resource-management integration. The repository license is MIT. Review dependencies, native components, and any resource bundle separately for the pinned artifact. [Tectonic license](https://github.com/tectonic-typesetting/tectonic/blob/master/LICENSE) |
| Overleaf Community Edition | Source of adapted web editor code under AGPL v3, the license Texium also uses. Adapted files name Overleaf, and `NOTICE` carries its copyright. Do not copy its logo or brand. [Overleaf license](https://github.com/overleaf/overleaf/blob/main/LICENSE) |
| TexLab | Candidate language server for Studio, under GPL v3. Review the selected release and packaging model before shipping it. [TexLab license](https://github.com/latex-lsp/texlab/blob/master/LICENSE) |
| CodeMirror | Local source editor. The view package is MIT. Check the selected editor packages and extensions individually. [CodeMirror view license](https://github.com/codemirror/view/blob/main/LICENSE) |
| PDF.js | Local PDF viewer under Apache-2.0. [PDF.js repository](https://github.com/mozilla/pdf.js#license) |
| Yrs and Yjs | Synchronization candidates. Both publish MIT licenses. [Yrs license](https://github.com/y-crdt/y-crdt/blob/main/LICENSE) and [Yjs license](https://github.com/yjs/docs/blob/main/license.md) |
| Axum and Tokio | Rust web services and async runtime candidates under MIT. [Axum license](https://github.com/tokio-rs/axum#license) and [Tokio license](https://github.com/tokio-rs/tokio#license) |
| Tauri | Studio shell candidate. Upstream identifies MIT or MIT/Apache-2.0 depending on the component. [Tauri license section](https://github.com/tauri-apps/tauri#license) |
| Gitoxide | Git integration candidate under MIT or Apache-2.0. [Gitoxide license section](https://github.com/GitoxideLabs/gitoxide#license) |
| SQLite | Local metadata candidate. SQLite dedicates its deliverable code and documentation to the public domain. [SQLite copyright](https://www.sqlite.org/copyright.html) |
| PostgreSQL | Server persistence candidate under the PostgreSQL License. [PostgreSQL license](https://www.postgresql.org/about/licence/) |

Record exact revisions, SPDX identifiers, transitive and native dependencies,
notices, and distribution obligations when evaluating those integrations.

## Inventory for a specific portable kit

From the project containing the runtime, run `texium runtime verify` and,
when there is a package manifest, `TEXIUM_OFFLINE=1 texium sync`. Then
run this command from the Texium workspace used to build the CLI.

```sh
python3 tools/inventory.py /path/to/paper-kit > target/portable-inventory.json
```

The script reads the current runtime pin, the installed TeX Live database
and project package pins. It also runs Cargo metadata offline against the
workspace lockfile. The Rust list covers the full dependency graph, including
platform-specific crates that may be absent from a particular executable.
Use a checkout matching the build and a populated Cargo cache.

The report preserves TeX Live catalogue labels verbatim. It includes Package
and TLCore records, including configuration records. Review missing fields
first, then check each component's notices and source against the files
actually shipped. Local package pins with a matching name and revision get
a runtime license hint. Mirror pins need independent review. The inventory
does not verify file integrity, inspect native libraries or establish
permission to redistribute the kit.

For version 2 and 3 package locks, the report lists native component pins
separately from cached inputs. It includes installed collection membership
and compares locked component revisions and platforms against the selected
runtime database. Investigate any names in `runtime_record_mismatches`
before distribution. An empty list only indicates matching metadata.
