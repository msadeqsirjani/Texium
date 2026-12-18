use anyhow::{ensure, Context, Result};
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Component, Path, PathBuf};
use std::process::Command;

#[derive(Default, Clone)]
pub(super) struct Entry {
    pub revision: u64,
    pub checksum: String,
    pub dependencies: BTreeSet<String>,
    pub files: BTreeSet<String>,
}

pub(super) struct Repository {
    pub source: Source,
    entries: BTreeMap<String, Entry>,
}

pub(super) enum Source {
    Local(PathBuf),
    Remote(String),
}

impl Repository {
    pub fn open<'a>(
        slot: &'a mut Option<Self>,
        url: Option<&str>,
        project: &Path,
    ) -> Result<&'a Self> {
        match slot {
            Some(repo) => Ok(repo),
            None => Ok(slot.insert(Self::discover(url, project)?)),
        }
    }

    fn discover(url: Option<&str>, project: &Path) -> Result<Self> {
        if let Some(url) = url {
            let file = super::remote::index(url)?;
            return Self::parse(Source::Remote(url.to_owned()), file);
        }
        let root = match crate::runtime::Runtime::load(project)?
            .map(|runtime| runtime.root.into_os_string())
            .or_else(|| env::var_os("TEXIUM_TEXLIVE_ROOT"))
        {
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
        Self::parse(Source::Local(root), file)
    }

    fn parse(source: Source, file: File) -> Result<Self> {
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
                let normalized;
                let path = if let Some(relative) = path.strip_prefix("RELOC/") {
                    normalized = format!("texmf-dist/{relative}");
                    normalized.as_str()
                } else {
                    path
                };
                if runtime
                    && (path.starts_with("texmf-dist/tex/latex/")
                        || path.starts_with("texmf-dist/tex/generic/")
                        || path.strip_prefix("texmf-dist/").is_some_and(|relative| {
                            super::RESOURCES
                                .iter()
                                .any(|(_, prefix)| relative.starts_with(prefix))
                        }))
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
                } else if let Some(value) = line.strip_prefix("containerchecksum ") {
                    entry.checksum = value.to_owned();
                } else if let Some(value) = line.strip_prefix("depend ") {
                    entry.dependencies.insert(value.to_owned());
                }
            }
        }
        if package {
            entries.insert(name, entry);
        }
        Ok(Self { source, entries })
    }

    pub fn owner(&self, file: &str) -> Result<String> {
        let suffix = format!("/{file}");
        let mut owners = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.files.iter().any(|path| path.ends_with(&suffix)))
            .map(|(name, _)| name);
        let owner = owners
            .next()
            .with_context(|| format!("no package provides {file}"))?;
        ensure!(
            owners.next().is_none(),
            "multiple packages provide {file}, use texium add"
        );
        Ok(owner.clone())
    }

    pub fn get(&self, name: &str) -> Result<&Entry> {
        let entry = self.entries.get(name).with_context(|| {
            format!("package {name:?} is missing from the selected TeX Live repository")
        })?;
        ensure!(entry.revision > 0, "missing revision for {name}");
        ensure!(
            !entry.files.is_empty(),
            "{name} has no supported runtime files"
        );
        for file in &entry.files {
            ensure!(
                !file.contains(['\\', ':'])
                    && Path::new(file)
                        .components()
                        .all(|c| matches!(c, Component::Normal(_))),
                "invalid package path {file}"
            );
        }
        Ok(entry)
    }
}
