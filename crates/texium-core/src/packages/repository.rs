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
    pub binaries: BTreeSet<String>,
    pub needs_binary: bool,
}

pub(super) struct Repository {
    pub source: Source,
    pub(super) entries: BTreeMap<String, Entry>,
    pub(super) collections: BTreeMap<String, Entry>,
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

    pub fn open_local<'a>(slot: &'a mut Option<Self>, root: &Path) -> Result<&'a Self> {
        if let Some(repo) = slot {
            return Ok(repo);
        }
        let file = File::open(root.join("tlpkg/texlive.tlpdb"))?;
        Ok(slot.insert(Self::parse(Source::Local(root.to_owned()), file)?))
    }

    pub fn binary(&self, key: &str) -> Result<&Entry> {
        let entry = self
            .entries
            .get(key)
            .with_context(|| format!("native component {key} is not installed"))?;
        ensure!(
            entry.revision > 0
                && !entry.binaries.is_empty()
                && entry.dependencies.is_empty()
                && !entry.needs_binary,
            "unsupported native component {key}"
        );
        Ok(entry)
    }

    fn parse(source: Source, file: File) -> Result<Self> {
        let mut entries = BTreeMap::new();
        let mut collections = BTreeMap::new();
        let mut collection = false;
        let mut name = String::new();
        let mut entry = Entry::default();
        let mut package = false;
        let mut runtime = false;
        let mut binary = false;
        for line in BufReader::new(file).lines() {
            let line = line?;
            if line.is_empty() {
                if collection {
                    collections.insert(std::mem::take(&mut name), std::mem::take(&mut entry));
                } else if package {
                    entries.insert(std::mem::take(&mut name), std::mem::take(&mut entry));
                }
                entry = Entry::default();
                package = false;
                collection = false;
                runtime = false;
                binary = false;
            } else if let Some(path) = line.strip_prefix(' ') {
                if binary {
                    entry.binaries.insert(path.to_owned());
                    continue;
                }
                let normalized;
                let path = if let Some(relative) = path.strip_prefix("RELOC/") {
                    normalized = format!("texmf-dist/{relative}");
                    normalized.as_str()
                } else {
                    path
                };
                if runtime && super::environment::supported(path) {
                    entry.files.insert(path.to_owned());
                }
            } else {
                runtime = line.starts_with("runfiles ");
                binary = line.starts_with("binfiles ");
                if let Some(value) = line.strip_prefix("name ") {
                    name = value.to_owned();
                } else if line == "category Collection" {
                    collection = true;
                } else if matches!(line.as_str(), "category Package" | "category TLCore") {
                    package = true;
                } else if let Some(value) = line.strip_prefix("revision ") {
                    entry.revision = value.parse().context("invalid TeX Live revision")?;
                } else if let Some(value) = line.strip_prefix("containerchecksum ") {
                    entry.checksum = value.to_owned();
                } else if let Some(value) = line.strip_prefix("depend ") {
                    if value.strip_suffix(".ARCH") == Some(&name) {
                        entry.needs_binary = true;
                    } else {
                        entry.dependencies.insert(value.to_owned());
                    }
                }
            }
        }
        if collection {
            collections.insert(name, entry);
        } else if package {
            entries.insert(name, entry);
        }
        Ok(Self {
            source,
            entries,
            collections,
        })
    }

    pub fn owner(&self, file: &str, engine: crate::Engine) -> Result<String> {
        let suffix = format!("/{file}");
        let mut owners = self
            .entries
            .iter()
            .filter(|(_, entry)| {
                entry.files.iter().any(|path| {
                    path.ends_with(&suffix) && super::environment::tex_input(path, Some(engine))
                })
            })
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
            !entry.files.is_empty() || entry.needs_binary,
            "{name} has no supported runtime files"
        );
        for file in &entry.files {
            ensure!(
                !file.contains(['\\', ':'])
                    && file
                        .split('/')
                        .all(|part| !part.is_empty() && part != "." && part != "..")
                    && Path::new(file)
                        .components()
                        .all(|c| matches!(c, Component::Normal(_))),
                "invalid package path {file}"
            );
        }
        Ok(entry)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn core_inputs_are_indexed_without_executables_or_collections() -> Result<()> {
        let mut db = tempfile::NamedTempFile::new()?;
        write!(
            db,
            "name classes
category TLCore
revision 4
runfiles size=2
 RELOC/tex/latex/classes/book.cls
 bin/test/tool

name binary
category TLCore
revision 5
runfiles size=1
 bin/test/tool

name collection
category Collection
revision 6
runfiles size=1
 RELOC/tex/latex/other/book.cls"
        )?;
        let repo = Repository::parse(Source::Local(PathBuf::new()), db.reopen()?)?;
        assert_eq!(repo.owner("book.cls", crate::Engine::PdfLatex)?, "classes");
        assert_eq!(repo.get("classes")?.files.len(), 1);
        assert!(repo.get("binary").is_err());
        assert!(repo.get("collection").is_err());
        Ok(())
    }

    /// Check the local database without downloading, installing or executing packages.
    #[test]
    #[ignore = "requires a local TeX Live package database"]
    fn audit_local_dependency_graph() -> Result<()> {
        let project = tempfile::tempdir()?;
        let repo = Repository::discover(None, project.path())?;
        let mut supported = 0;
        let mut blocked = 0;
        let mut blockers = BTreeMap::new();
        let mut checked = BTreeMap::new();
        let mut installation = None;
        for (name, entry) in &repo.entries {
            if entry.files.is_empty() {
                continue;
            }
            let mut pending = vec![name];
            let mut seen = BTreeSet::new();
            let mut missing = BTreeSet::new();
            while let Some(dep) = pending.pop() {
                if !seen.insert(dep) {
                    continue;
                }
                if repo.collections.contains_key(dep) {
                    if let Err(error) =
                        super::super::native::Installation::open(&mut installation, project.path())
                            .and_then(|tools| tools.collection(dep))
                    {
                        println!("{dep}: {error:#}");
                        missing.insert(dep);
                        *blockers.entry(dep).or_insert(0usize) += 1;
                    }
                    continue;
                }
                match repo.get(dep) {
                    Ok(package) if super::super::valid_name(dep) => {
                        if package.needs_binary
                            && !*checked.entry(dep).or_insert_with(|| {
                                super::super::native::Installation::open(
                                    &mut installation,
                                    project.path(),
                                )
                                .and_then(|tools| tools.bind(&repo, dep, package.files.is_empty()))
                                .is_ok()
                            })
                        {
                            missing.insert(dep);
                            *blockers.entry(dep).or_insert(0usize) += 1;
                        }
                        pending.extend(&package.dependencies)
                    }
                    _ => {
                        missing.insert(dep);
                        *blockers.entry(dep).or_insert(0usize) += 1;
                    }
                }
            }
            if missing.is_empty() {
                supported += 1;
            } else {
                println!("{name} requires {missing:?}");
                blocked += 1;
            }
        }
        let mut ranked: Vec<_> = blockers.into_iter().collect();
        ranked.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
        println!("Records: {}, complete graphs: {supported}, blocked graphs: {blocked}, without supported inputs: {}", repo.entries.len(), repo.entries.len()-supported-blocked);
        println!(
            "Most common unresolved requirements: {:?}",
            &ranked[..ranked.len().min(12)]
        );
        ensure!(supported > 0, "no resolvable packages");
        Ok(())
    }
}
