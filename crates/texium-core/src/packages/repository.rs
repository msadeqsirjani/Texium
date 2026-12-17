use anyhow::{ensure, Context, Result};
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Component, Path, PathBuf};
use std::process::Command;

#[derive(Default)]
pub(super) struct Entry {
    pub revision: u64,
    pub dependencies: BTreeSet<String>,
    pub files: BTreeSet<String>,
}

pub(super) struct Repository {
    pub root: PathBuf,
    entries: BTreeMap<String, Entry>,
}

impl Repository {
    pub fn open(slot: &mut Option<Self>) -> Result<&Self> {
        match slot {
            Some(repo) => Ok(repo),
            None => Ok(slot.insert(Self::discover()?)),
        }
    }

    fn discover() -> Result<Self> {
        let root = match env::var_os("TEXIUM_TEXLIVE_ROOT") {
            Some(path) => PathBuf::from(path),
            None => {
                let output = Command::new("kpsewhich")
                    .arg("-var-value=TEXMFROOT")
                    .output()
                    .context("could not run kpsewhich; set TEXIUM_TEXLIVE_ROOT")?;
                let path = std::str::from_utf8(&output.stdout)?.trim();
                ensure!(
                    output.status.success() && !path.is_empty(),
                    "could not locate TeX Live"
                );
                PathBuf::from(path)
            }
        };
        let database = root.join("tlpkg/texlive.tlpdb");
        let file =
            File::open(&database).with_context(|| format!("cannot open {}", database.display()))?;
        let mut entries = BTreeMap::new();
        let mut name = String::new();
        let mut entry = Entry::default();
        let mut package = false;
        let mut runtime = false;
        for line in BufReader::new(file).lines() {
            let line = line?;
            if line.is_empty() {
                if package {
                    entries.insert(std::mem::take(&mut name), std::mem::take(&mut entry));
                }
                entry = Entry::default();
                package = false;
                runtime = false;
            } else if let Some(path) = line.strip_prefix(' ') {
                if runtime
                    && (path.starts_with("texmf-dist/tex/latex/")
                        || path.starts_with("texmf-dist/tex/generic/"))
                {
                    entry.files.insert(path.to_owned());
                }
            } else {
                runtime = line.starts_with("runfiles ");
                if let Some(value) = line.strip_prefix("name ") {
                    name = value.to_owned();
                } else if line == "category Package" {
                    package = true;
                } else if let Some(value) = line.strip_prefix("revision ") {
                    entry.revision = value.parse().context("invalid TeX Live revision")?;
                } else if let Some(value) = line.strip_prefix("depend ") {
                    entry.dependencies.insert(value.to_owned());
                }
            }
        }
        if package {
            entries.insert(name, entry);
        }
        Ok(Self { root, entries })
    }

    pub fn get(&self, name: &str) -> Result<&Entry> {
        let entry = self.entries.get(name).with_context(|| {
            format!("package {name:?} is missing from the installed TeX Live repository")
        })?;
        ensure!(entry.revision > 0, "missing revision for {name}");
        ensure!(
            !entry.files.is_empty(),
            "{name} has no supported LaTeX or generic input files"
        );
        for file in &entry.files {
            ensure!(
                !file.contains('\\')
                    && Path::new(file)
                        .components()
                        .all(|c| matches!(c, Component::Normal(_))),
                "invalid package path {file}"
            );
        }
        Ok(entry)
    }
}
