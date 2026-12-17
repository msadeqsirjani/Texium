# Texium

Texium is a Rust-based LaTeX toolchain with a local CLI, reusable compilation
library, and project package management for existing TeX Live installations.

## Build and run

Install Rust 1.89 or newer and a TeX distribution with `latexmk` and at least one
of pdfLaTeX, XeLaTeX, or LuaLaTeX. Make sure their executables are available on
`PATH`. Building the XZ reader requires a C toolchain or an installed
liblzma development package. Remote package downloads use `curl` on `PATH`.
The macOS toolchain was verified with TeX Live 2025.

```sh
cargo install --path crates/texium --locked
texium doctor
texium init paper
texium build paper/main.tex
texium watch paper/main.tex --engine lualatex
```

With no source argument, the CLI looks for `main.tex` in the current directory.
It runs `latexmk` from the entry point's parent directory, so relative document
inputs resolve from there. Successful builds produce PDFs, logs, and SyncTeX
data under `.texium/build/<engine>/` in that directory. Watch mode keeps updating
the PDF as source dependencies change. Press Ctrl+C to stop. Each output
directory permits one active Texium build or watch session.

Texium uses `latexmk` for references, bibliography generation, and dependency
tracking. It ignores automatic `latexmk` configuration scripts and disables
engine shell escape. Use this local prototype with documents you trust.

## Project packages

Run package commands beside the main document. For example, in the `paper`
directory created above, install the TeX Live package named `mathtools`.

```sh
cd paper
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

Texium locates the installed tree through `kpsewhich`. Set
`TEXIUM_TEXLIVE_ROOT` to select a tree containing `tlpkg/texlive.tlpdb` and
`texmf-dist`. The current importer caches runtime files from `tex/latex`
and `tex/generic` under `.texium/packages/<checksum>`. Dependencies come
from the TeX Live database. Project sources take precedence, followed by
cached inputs and the usual TeX search path. Engines, fonts, and other
resources come from the host installation. Build and watch verify packages
at startup. Restart watch after changing package requirements.

### HTTPS repositories and offline builds

To use a TeX Live network mirror, put its HTTPS root in `Texium.toml`.

```toml
repository = "https://mirrors.mit.edu/CTAN/systems/texlive/tlnet"
packages = ["mathtools"]
```

Run `texium update` when switching sources. Texium trusts the selected
mirror's HTTPS index and verifies each package archive against its SHA-512
checksum. It extracts only listed LaTeX and generic inputs. The lockfile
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
implicit requirements. Add missing packages explicitly. Host executables,
precompiled formats, fonts, and bibliography tools still participate in
the build. Documents have the filesystem permissions of the current user.

### Legacy commands

From the directory containing the manifest, prefix an existing command with
`texium`. Supported commands are `pdflatex`, `xelatex`, `lualatex`,
`latexmk`, `bibtex`, `biber`, and `kpsewhich`.

```sh
texium kpsewhich amsmath.sty
texium pdflatex -halt-on-error main.tex
```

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
The default single trial is a compatibility check. Broader workloads and
cross-platform verification are pending.

LuaLaTeX needs a writable font cache. If the TeX Live user cache is
unavailable in a restricted environment, set both `TEXMFVAR` and
`TEXMFCACHE` to the same writable directory before running builds or
comparisons.

See the
[upstream review](docs/upstreams.md) for the integration and licensing status.
