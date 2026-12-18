# Texium

[Implementation checklist](docs/implementation-checklist.md)

Texium is a Rust-based LaTeX toolchain with a local CLI, reusable compilation
library, project package management, and portable TeX Live runtimes.

## Build and run

Build with Rust 1.89 or newer and a C toolchain or liblzma development
package. The portable installer uses `curl`, `tar`, and Perl on the host.
TeX Live supplies the engines, fonts, formats, BibTeX and `latexmk`.
The latter also needs Perl at build time on Unix.

```sh
cargo install --path crates/texium --locked
texium init paper
cd paper
texium runtime install
texium doctor
texium build
texium watch --engine lualatex
```

To use a system toolchain instead, skip `texium runtime install`. Make
`latexmk` and at least one of pdfLaTeX, XeLaTeX, or LuaLaTeX available on
`PATH`. Existing projects select the system toolchain until a runtime is pinned.

With no source argument, the CLI looks for `main.tex` in the current directory.
It runs `latexmk` from the entry point's parent directory, so relative document
inputs resolve from there. Successful builds produce PDFs, logs, and SyncTeX
data under `.texium/build/<engine>/` in that directory. Watch mode keeps updating
the PDF as source dependencies change. Press Ctrl+C to stop. Each output
directory permits one active Texium build or watch session.

Set `engine = "xelatex"` in the `Texium.toml` beside the entry point to
choose a default for build and watch. Valid engines are `pdflatex` (the
default), `xelatex`, and `lualatex`. The `--engine` flag takes precedence.

Use `texium build --locked` or `texium watch --locked` to require an existing
`Texium.toml` and matching `Texium.lock`. This disables automatic package
additions even when `auto_install = true`. Run `texium update` to create or
refresh the lock before building. Use `TEXIUM_OFFLINE=1` to disable downloads.

Texium uses `latexmk` for references, bibliography generation, and dependency
tracking. It ignores automatic `latexmk` configuration scripts and disables
engine shell escape. Use trusted documents and runtime sources.

## Local web editor

Run `texium serve` in a trusted project containing `main.tex`. Open the
private URL printed in the terminal. Each session uses a random port on
127.0.0.1 and a new access key. Keep the URL private. Stop the server with
Ctrl+C.

Use Ctrl+S or ⌘S to save. Ctrl+Enter or ⌘Enter saves changes and compiles
with the project default or the engine selected in the toolbar. Compilation
uses the same local settings as `texium build`, including any opt-in
automatic package installation. Opening the editor triggers an initial compile. The last successful PDF
remains visible after a failed build. Use the page and zoom controls to
navigate, or download the PDF. Share exports a copy of the PDF or current source.

Use Ctrl+K or ⌘K to jump to a file, section, label or bibliography key.
Switch tabs to keep multiple edits open. Select **Live** to save and compile
after a 1.2-second typing pause. Live starts off each session. When LaTeX
reports a project file and line number, click the error link to jump there.

After two successful builds, select **Compare** to review the previous and
current PDFs. The overlay shows removed ink in rose and added ink in teal.
Use Before and After to read overlapping text. The changed-pages button
cycles through pages with visible differences at the comparison resolution.
The browser keeps the two most recent successful PDFs for this session.

The file tree lists regular .tex, .bib, .sty and .cls files at startup.
The editor accepts UTF-8 files up to 2 MiB each. Save writes all edited files.
Visual Editor displays bold, italic, emphasis, section and subsection commands
inline. Other commands retain their LaTeX syntax. If a save detects an external change,
copy your edits before reloading and merge them with the file on disk.
The server runs with your local account's permissions. Use trusted documents
only and keep the listener private. It has no compilation sandbox or remote
user management.

## Portable runtime

Run `texium runtime install` beside the main document. Texium downloads the
official installer from the MIT CTAN mirror over HTTPS, checks its SHA-512
digest against the mirror's checksum, and runs a portable TeX Live Basic
installation in a staging directory. It adds XeTeX, latexmk, fontspec, xcolor
and mathtools, then selects the finished tree under `.texium/runtimes/`.

To migrate a trusted, self-contained TeX Live installation, run
`texium migrate --from texlive`. Texium copies the entire tree reported by
`kpsewhich -var-value=TEXMFROOT` into the project and pins the copy. Set
`TEXIUM_TEXLIVE_ROOT` to select a different source. Allow enough disk space
for a full copy. The source stays unchanged. Migration requires one platform,
the three engines and their formats, latexmk, BibTeX, kpsewhich, fonts and the
TeX Live database. For a split system installation use the system toolchain
or `texium runtime install`. A different existing pin requires an explicit
`texium runtime upgrade DIRECTORY`.

Commit `Texium.runtime.lock` alongside the document. Its SHA-256 digest covers
the platform-specific tree, including generated formats, fonts, executable
contents and link targets. Run `texium runtime verify` to rehash the tree.
An existing pin requires its exact runtime. Repeating the install command
verifies an installed pin. A missing runtime requires the matching export.

To take the build environment offline, run `texium export ../paper-kit`.
It creates a new directory containing the CLI, runtime, project manifest,
lockfiles and verified packages. By default the directory is named
`texium-export`. Move the complete directory, including the hidden
`.texium` tree, to a compatible machine. Preserve symbolic links and
executable permissions. Copy your document sources into the directory
and run `TEXIUM_OFFLINE=1 ./texium build` there.

To transfer just the TeX Live runtime, export to a new directory and
import from the receiving project.

```sh
texium runtime export ../paper-runtime
# In the receiving project with its copy of Texium.runtime.lock
texium runtime import ../paper-runtime
texium runtime verify
texium doctor
```

Run `texium runtime upgrade` for a fresh installation or pass a local
runtime directory to upgrade offline. Use `texium runtime rollback` to
verify and switch to the previous local snapshot. Exports include only
the active tree. To repair a damaged tree, import a matching clean export.
Texium preserves the damaged copy under `.texium/runtimes/damaged-*/`.

Builds and watch sessions use the runtime selected
at startup. Mutable font caches live in `.texium/runtime-cache/`.
The distribution includes Latin Modern and Computer Modern. Documents
requesting other system fonts need those fonts on the receiving machine.

## Project packages

Run package commands beside the main document. For example, install the TeX Live package named `mathtools`.

```sh
texium add mathtools
texium tree
texium build
```

Add `\usepackage{mathtools}` to the preamble to use it. The first `add`
creates `Texium.toml` with `packages = ["mathtools"]`. Commit it alongside
`Texium.lock`, which records exact revisions, dependencies, and SHA-256
checksums. The tree shows transitive requirements such as `amsmath` and
marks repeated entries with `(*)`.

- `texium add PACKAGE` preserves existing pins and resolves new requirements.
- `texium sync` verifies cached files and restores missing packages from the
  shared cache or matching repository revisions. If a checksum fails, move the affected cache directory
  outside `.texium/packages` and run sync again.
- `texium update` resolves the current manifest against the selected repository.
  Use it after editing the package list or upgrading TeX Live.

The selected runtime supplies the local repository. With a system toolchain,
Texium locates the installed tree through `kpsewhich`. Set
`TEXIUM_TEXLIVE_ROOT` to select a tree containing `tlpkg/texlive.tlpdb` and
`texmf-dist`. Texium caches LaTeX and generic inputs, engine-specific inputs,
plain TeX files, BibTeX databases and styles, MakeIndex styles, and font
files from the tfm, type1, opentype, truetype, vf, enc, afm and cmap trees
under `.texium/packages/<checksum>`. Run `texium update` to
include these resources in older pins.

LuaLaTeX looks in `tex/lualatex` and `tex/luatex` and exposes Lua modules
through `LUAINPUTS`, including the `lua-alt-getopt` and `lua-tinyyaml`
libraries and `lua-uca`. Texium exposes glyph lists through `TEXFONTMAPS`
and XeTeX font mappings through `MISCFONTS`.
XeLaTeX looks in `tex/xelatex` and `tex/xetex`.
Engine-specific directories take precedence over shared inputs.
The same selection applies to direct engine aliases. Generic commands
such as `kpsewhich` can search all four directories.

Texium indexes supported input files in TeX Live `Package` and `TLCore`
records, including KOMA-Script. The input cache excludes executable tools.
Dependencies come from the TeX Live database. Project sources take precedence, followed by
cached inputs and the usual TeX search path. The selected toolchain still provides
engines, font maps, formats and fallback resources. Build and watch verify packages
at startup. Restart watch after changing package requirements.

### Platform-specific dependencies

When a package depends on its own `.ARCH` component, Texium looks up
the corresponding binary record in the active TeX Live installation.
For example, `texium add epstopdf-pkg` can resolve the `epstopdf` tools
already present in that installation. Use `texium tree` to see the selected
platform and binary revision. Texium keeps these tools in the runtime.
It never installs them from a package mirror or copies them into the shared
package cache.

For system installations, put the TeX Live `bin/<platform>` directory
containing `kpsewhich` on PATH. The selected tools must resolve there.
A pinned portable runtime takes precedence. `TEXIUM_TEXLIVE_ROOT` selects
a package source only. If a tool is missing, install it in the toolchain
or select a runtime that supplies it.

Input-only locks use version 1. Native dependencies require version 2.
Projects using installed collections require version 3.
Sync and build check the platform and SHA-256 digests of the listed tool
files. Run `texium update` after intentionally changing tools or platforms.
This check covers the files in the binary record. External interpreters,
libraries and supporting programs may still be required. Shell escape
remains disabled for managed builds.

### Installed collections

A document class such as `yb-book` can depend on whole TeX Live collections.
Texium resolves these requirements against the active installation, including
when the package source is an HTTPS mirror. The collections must already be
installed. Use `texium tree` to see the number of installed records for each
collection. The lock records the platform, nested collections, component
revisions and platform-specific binary revisions.

Collection files stay in the distribution. Sync checks membership and
revisions in the installed database. It does not hash every collection file.
Use `texium runtime verify` to check an entire pinned portable tree.
A missing component or a changed revision stops sync. After an intentional
distribution update, run `texium update` to refresh the pins.
Projects with `isolated = true` cannot rely on distribution collections.

### Automatic installation

Set `auto_install = true` in a trusted project's `Texium.toml` to let
`texium build` initialize a missing package lock and retry when LaTeX
reports a missing `.sty` or `.cls` file. Texium looks up the exact filename
in the selected repository, adds its unique owner to the manifest and
preserves existing pins. A build can add up to 16 packages directly.
Review the manifest and lockfile changes before committing. Installed
packages remain pinned even if a later compile step fails.

Automatic installation defaults to off. Ambiguous matches require
`texium add PACKAGE`. Watch and legacy commands use the existing lock.
Run a one-shot build before starting watch to resolve missing inputs.

### HTTPS repositories and offline builds

To use a TeX Live network mirror, put its HTTPS root in `Texium.toml`.

```toml
repository = "https://mirrors.mit.edu/CTAN/systems/texlive/tlnet"
packages = ["mathtools"]
```

Run `texium update` when switching sources. Texium trusts the selected
mirror's HTTPS index and verifies each package archive against its SHA-512
checksum. It extracts only supported files listed in the package index. The lockfile
records the source and SHA-256 hashes of installed contents. A rolling
mirror can retire revisions. Keep a copy of the cache for long-lived projects.

Texium copies verified packages between projects through a shared store.
Set `TEXIUM_CACHE_DIR` to an absolute directory to choose its location.
The default is `texium/packages` under `XDG_CACHE_HOME`, `LOCALAPPDATA`, or
`~/.cache`, in that order. Projects can operate with just their local cache
when the default shared directory cannot be created.

With `Texium.toml` and `Texium.lock` in a second project, run
`TEXIUM_OFFLINE=1 texium sync` to restore from cache. Setting
`TEXIUM_OFFLINE` disables Texium's network downloads. Unset it to download
missing packages again.

### Isolated package lookup

Set `isolated = true` to restrict `TEXINPUTS` to project files and locked
package directories. Include the base classes and drivers your document uses.
For example, this manifest builds an article with pdfLaTeX on TeX Live 2025.

```toml
isolated = true
packages = ["latex", "l3backend", "amsmath"]
```

Run `texium update` and then `texium build`. The TeX Live database can omit
implicit requirements. Add missing packages explicitly. The selected
runtime supplies formats, fonts, and bibliography tools. Documents have
the filesystem permissions of the current user.

### Legacy commands

From the directory containing the manifest, prefix an existing command with
`texium`. Supported commands are `pdflatex`, `xelatex`, `lualatex`,
`latex`, `tex`, `pdftex`, `xetex`, `luatex`, `latexmk`, `bibtex`, `biber`, `makeindex`
and `kpsewhich`.

```sh
texium kpsewhich amsmath.sty
texium pdflatex -halt-on-error main.tex
```

With the corresponding formats installed, direct commands also support
`ptex`, `eptex`, `uptex`, `euptex`, `platex`, `uplatex` and the `-dev` variants
of latex, pdflatex, xelatex, lualatex, platex and uplatex. Development
files take precedence only for those development formats. For example,
`texium kpsewhich --progname=platex pxrubrica.sty` searches pLaTeX inputs.
Managed build and watch keep their three stable engine choices.

These commands pass arguments through and use the underlying tool's output
locations and configuration. On Unix, existing scripts can also use a
dedicated directory of symlinks to the installed Texium executable.

```sh
mkdir -p .texium/bin
ln -s "$(command -v texium)" .texium/bin/pdflatex
PATH="$PWD/.texium/bin:$PATH" pdflatex -halt-on-error main.tex
```

## Development

The `texium` binary parses arguments and reports results. The `texium-core`
library exposes `init`, `Toolchain::detect`, and `Build`. It resolves source
paths, holds the output lock during compilation, and reports typed errors.
The `latexmk` module owns driver flags for each engine and build mode.

Run the Rust checks without a TeX installation.

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
```

## Compatibility and benchmarks

To measure dependency coverage against a local TeX Live installation, run
the following check. Set `TEXIUM_TEXLIVE_ROOT` to select a specific tree.
The check walks the index without installing packages. A complete graph
means every dependency has supported inputs, a matching native component
or an installed collection with its member revisions available.
The audit reads and hashes the required tools from the active installation.
Compilation and file availability require separate checks.

```sh
cargo test --release -p texium-core --locked audit_local_dependency_graph -- --ignored --nocapture
```

The package stress test generates a temporary local repository with cycles,
installs packages concurrently into separate projects sharing one cache,
and restores them with the repository disconnected. It also checks that
simultaneous additions to one project preserve all direct dependencies.
CI uses 32 packages. To run a larger trial locally, use the release binary.

```sh
cargo build --release --locked
python3 tests/package_stress.py --texium target/release/texium --packages 512 --workers 3
```

For an offline end-to-end test, point the following command at an exported
runtime. It imports into a temporary project, adds amsmath and exports the
CLI, runtime and package pins. The test moves the export and renames the
original project. It then runs all three engines with the exported CLI and
`--locked`, checks the recorded input paths and verifies the runtime after
compilation.

```sh
python3 tests/runtime.py --texium target/release/texium --runtime /path/to/paper-runtime
```

Replace `--runtime /path/to/paper-runtime` with `--install` to download a
fresh TeX Live tree in the temporary project. The CI workflow runs this
download test on Linux, macOS and Windows only when manually dispatched.
Pushes and pull requests run Rust checks on all three platforms and the
PDF comparison on Linux.

Build the release binary and run the comparison with Python 3, Poppler's
`pdftotext` and `pdftoppm`, and a TeX installation that includes `amsmath`,
`graphicx`, and BibTeX.

```sh
cargo build --workspace --release --locked
python3 tests/compatibility.py --texium target/release/texium --runs 5
```

Each trial compares Texium with direct `latexmk` on separate copies of the same
academic document. The script checks a fresh build, an unchanged rebuild, and a
rebuild after editing an included section. It verifies references, extracted
text, and page pixels at 120 DPI. It alternates command order across trials and
reports median build times excluding PDF verification. System font and file
caches can persist between trials. Use `--engine xelatex` to select one engine.
The default single trial is a compatibility check.

Run `python3 tests/documents.py --texium target/release/texium` with a local
TeX Live database to compare the academic paper, a KOMA-Script report,
Beamer slides with TikZ, and a Unicode document with direct `latexmk`.
The Unicode fixture uses XeLaTeX and LuaLaTeX. The other fixtures use all
three engines. Each test restores locked packages from a shared cache offline,
checks the sources of selected inputs, and compares text and rendered pages.
The first `build --locked` restores the packages without a separate sync.
The LuaLaTeX run uses the manifest default and the other runs override it.
Use `--fixture slides` to run one document.

On installations without a TeX Live database, use `--local-inputs` as in
Ubuntu CI. This creates a temporary package from selected classes and styles
located by `kpsewhich`. Other dependencies come from the system TeX tree.
This checks offline restoration and input selection without testing the full
TeX Live dependency graph. Use `--system` to skip package restoration entirely.

LuaLaTeX needs a writable font cache. If the TeX Live user cache is
unavailable in a restricted environment, set both `TEXMFVAR` and
`TEXMFCACHE` to the same writable directory before running builds or
comparisons.

See the
[upstream review](docs/upstreams.md) for the integration and licensing status.
