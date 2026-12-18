use super::{manifest, Resolution, LOCK, MANIFEST};
use crate::Engine;
use anyhow::{Context, Result};
use std::collections::BTreeMap;
use std::env;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

// These trees must never shadow the stable LaTeX kernel in managed builds.
const DEVELOPMENT: &str = "tex/latex-dev/";
const PTEX: &str = "tex/ptex/";
const UPTEX: &str = "tex/uptex/";
const PLATEX: &str = "tex/platex/";
const UPLATEX: &str = "tex/uplatex/";
const SPECIAL: &[&str] = &[DEVELOPMENT, PTEX, UPTEX, PLATEX, UPLATEX];

pub fn is_legacy_format(name: &str) -> bool {
    format_trees(name).is_some()
}

fn format_trees(name: &str) -> Option<&'static [&'static str]> {
    match name {
        "latex" => Some(COMMON),
        "tex" | "pdftex" => Some(&[PLAIN, "tex/generic/"]),
        "xetex" => Some(&["tex/xetex/", PLAIN, "tex/generic/"]),
        "luatex" => Some(&["tex/luatex/", PLAIN, "tex/generic/"]),
        "ptex" | "eptex" => Some(&[PTEX, PLAIN, "tex/generic/", "tex/latex/"]),
        "uptex" | "euptex" => Some(&[UPTEX, PTEX, PLAIN, "tex/generic/", "tex/latex/"]),
        "platex" => Some(&[PLATEX, "tex/latex/", "tex/generic/"]),
        "uplatex" => Some(&[UPLATEX, PLATEX, "tex/latex/", "tex/generic/"]),
        "platex-dev" => Some(&[DEVELOPMENT, PLATEX, "tex/latex/", "tex/generic/"]),
        "uplatex-dev" => Some(&[DEVELOPMENT, UPLATEX, PLATEX, "tex/latex/", "tex/generic/"]),
        "latex-dev" | "pdflatex-dev" => Some(&[DEVELOPMENT, "tex/latex/", "tex/generic/"]),
        "xelatex-dev" => Some(&[
            DEVELOPMENT,
            "tex/xelatex/",
            "tex/latex/",
            "tex/xetex/",
            "tex/generic/",
        ]),
        "lualatex-dev" => Some(&[
            DEVELOPMENT,
            "tex/lualatex/",
            "tex/latex/",
            "tex/luatex/",
            "tex/generic/",
        ]),
        _ => None,
    }
}

const PLAIN: &str = "tex/plain/";
// These TeX Live script directories provide importable Lua libraries.
const LUA_MODULES: &[&str] = &[
    "scripts/lua-alt-getopt/",
    "scripts/lua-tinyyaml/",
    "scripts/lua-uca/",
];
const EXTRA_RESOURCES: &[(&str, &str)] = &[
    ("MISCFONTS", "fonts/misc/xetex/fontmapping/"),
    ("TEXFONTMAPS", "fonts/map/glyphlist/"),
    ("AFMFONTS", "fonts/afm/"),
    ("CMAPFONTS", "fonts/cmap/"),
    ("INDEXSTYLE", "makeindex/"),
];

pub(super) fn additional_tree(path: &str) -> Option<&'static str> {
    let relative = path.strip_prefix("texmf-dist/")?;
    std::iter::once(PLAIN)
        .chain(SPECIAL.iter().copied())
        .chain(LUA_MODULES.iter().copied())
        .chain(EXTRA_RESOURCES.iter().map(|(_, dir)| *dir))
        .find(|dir| relative.starts_with(dir))
}

const COMMON: &[&str] = &["tex/latex/", "tex/generic/", PLAIN];
const LUA: &[&str] = &["tex/lualatex/", "tex/luatex/"];
const XE: &[&str] = &["tex/xelatex/", "tex/xetex/"];

fn subtrees(engine: Option<Engine>) -> impl Iterator<Item = &'static str> {
    LUA.iter()
        .filter(move |_| engine.is_none_or(|e| e == Engine::LuaLatex))
        .chain(
            XE.iter()
                .filter(move |_| engine.is_none_or(|e| e == Engine::XeLatex)),
        )
        .chain(COMMON)
        .copied()
}

pub(super) fn engine_input(path: &str) -> bool {
    path.strip_prefix("texmf-dist/")
        .is_some_and(|file| LUA.iter().chain(XE).any(|dir| file.starts_with(dir)))
}

pub(super) fn tex_input(path: &str, engine: Option<Engine>) -> bool {
    path.strip_prefix("texmf-dist/")
        .is_some_and(|file| subtrees(engine).any(|dir| file.starts_with(dir)))
}

pub(super) fn supported(path: &str) -> bool {
    tex_input(path, None)
        || path.strip_prefix("texmf-dist/").is_some_and(|file| {
            SPECIAL.iter().any(|dir| file.starts_with(dir))
                || (file.ends_with(".lua") && LUA_MODULES.iter().any(|dir| file.starts_with(dir)))
                || RESOURCES
                    .iter()
                    .chain(EXTRA_RESOURCES)
                    .any(|(_, dir)| file.starts_with(dir))
        })
}

const RESOURCES: &[(&str, &str)] = &[
    ("BIBINPUTS", "bibtex/bib/"),
    ("BSTINPUTS", "bibtex/bst/"),
    ("TFMFONTS", "fonts/tfm/"),
    ("T1FONTS", "fonts/type1/"),
    ("OPENTYPEFONTS", "fonts/opentype/"),
    ("TTFONTS", "fonts/truetype/"),
    ("VFFONTS", "fonts/vf/"),
    ("ENCFONTS", "fonts/enc/"),
];

/// The search path for managed LaTeX inputs, shared by builds and legacy commands.
pub struct Environment {
    pub(crate) runtime: Option<crate::runtime::Runtime>,
    pub(crate) inputs: Option<OsString>,
    pub(crate) resources: BTreeMap<&'static str, OsString>,
    pub(crate) native_checksums: Vec<String>,
    isolated: bool,
}

impl Environment {
    pub fn load(root: &Path) -> Result<Self> {
        Self::load_for_engine(root, None)
    }

    pub fn load_for_engine(root: &Path, engine: Option<Engine>) -> Result<Self> {
        Self::load_for_build(root, engine, false)
    }

    pub(crate) fn load_for_build(
        root: &Path,
        engine: Option<Engine>,
        require_lock: bool,
    ) -> Result<Self> {
        Self::load_with_trees(
            root,
            subtrees(engine).collect(),
            engine.is_none_or(|e| e == Engine::LuaLatex),
            require_lock,
        )
    }

    pub fn load_for_program(root: &Path, program: &str) -> Result<Self> {
        match format_trees(program) {
            Some(trees) => Self::load_with_trees(
                root,
                trees.to_vec(),
                matches!(program, "luatex" | "lualatex-dev"),
                false,
            ),
            None => Self::load_for_engine(root, program.parse().ok()),
        }
    }

    fn load_with_trees(
        root: &Path,
        mut trees: Vec<&'static str>,
        lua: bool,
        require_lock: bool,
    ) -> Result<Self> {
        let runtime = crate::runtime::Runtime::load(root)?;
        let has_manifest = root.join(MANIFEST).try_exists()?;
        if require_lock {
            anyhow::ensure!(
                has_manifest && root.join(LOCK).try_exists()?,
                "--locked requires Texium.toml and Texium.lock; run texium update first"
            );
        }
        if !has_manifest {
            return Ok(Self {
                runtime,
                inputs: None,
                resources: BTreeMap::new(),
                native_checksums: Vec::new(),
                isolated: false,
            });
        }
        let document = manifest(root)?;
        let isolated = document
            .get("isolated")
            .map(|value| value.as_bool().context("isolated must be a boolean"))
            .transpose()?
            .unwrap_or(false);
        let locked = Resolution::from_manifest(root, &document)?;
        let paths = locked.sync(root)?;
        let mut native_checksums: Vec<_> = locked
            .packages
            .into_values()
            .filter_map(|package| package.native.map(|pin| pin.sha256))
            .collect();
        if !locked.collections.is_empty() {
            use sha2::{Digest, Sha256};
            native_checksums.push(format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&locked.collections)?)
            ));
        }
        let mut resources = BTreeMap::new();
        let search =
            |variable: &str, subdirs: &[&str], restrict: bool| -> Result<Option<OsString>> {
                let mut directories = vec![PathBuf::from(".")];
                for subtree in subdirs {
                    for path in &paths {
                        let directory = path.join("texmf-dist").join(subtree.trim_end_matches('/'));
                        if directory.is_dir() {
                            let mut recursive = directory.into_os_string();
                            recursive.push("//");
                            directories.push(recursive.into());
                        }
                    }
                }
                if directories.len() == 1 && variable != "TEXINPUTS" {
                    return Ok(None);
                }
                if !restrict {
                    // An empty component includes Kpathsea distribution defaults.
                    if runtime.is_some() {
                        directories.push(PathBuf::new());
                    } else {
                        directories
                            .extend(env::split_paths(&env::var_os(variable).unwrap_or_default()));
                    }
                }
                Ok(Some(env::join_paths(directories)?))
            };
        for &(variable, subtree) in RESOURCES.iter().chain(EXTRA_RESOURCES) {
            if let Some(value) = search(variable, &[subtree], false)? {
                resources.insert(variable, value);
            }
        }
        let inputs = search("TEXINPUTS", &trees, isolated)?;
        if lua {
            trees.extend_from_slice(LUA_MODULES);
            if let Some(value) = search("LUAINPUTS", &trees, false)? {
                resources.insert("LUAINPUTS", value);
            }
        }
        Ok(Self {
            resources,
            native_checksums,
            runtime,
            inputs,
            isolated,
        })
    }

    pub fn apply(&self, command: &mut Command) -> Result<()> {
        if let Some(runtime) = &self.runtime {
            runtime.apply(command)?;
        }
        command.envs(&self.resources);
        if self.isolated {
            // Kpathsea checks program-specific variables before the generic value.
            for (key, _) in env::vars_os() {
                let name = key.to_string_lossy().to_ascii_uppercase();
                if name.starts_with("TEXINPUTS.") || name.starts_with("TEXINPUTS_") {
                    command.env_remove(key);
                }
            }
        }
        if let Some(inputs) = &self.inputs {
            command.env("TEXINPUTS", inputs);
        }
        Ok(())
    }
}
