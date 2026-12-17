# Texium

Texium is a Rust-based LaTeX toolchain. The Phase 1 prototype provides a local
CLI and a reusable compilation library for existing TeX installations.

## Build and run

Install Rust 1.89 or newer and a TeX distribution with `latexmk` and at least one
of pdfLaTeX, XeLaTeX, or LuaLaTeX. Make sure their executables are available on
`PATH`. The macOS toolchain was verified with TeX Live 2025.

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

Package management, lockfiles, and isolated environments are the next roadmap
phase. Studio, Web, Server, and Refium are later milestones. See the
[upstream review](docs/upstreams.md) for the integration and licensing status.
