//! Locked TeX package resolution and installation.
mod cache;
mod remote;
mod repository;

use anyhow::{ensure, Context, Result};
use repository::Repository;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use toml_edit::{Array, DocumentMut};

const MANIFEST: &str = "Texium.toml";
const LOCK: &str = "Texium.lock";

#[derive(Serialize, Deserialize)]
struct Package {
    // Older pins hashed only latex and generic inputs.
    #[serde(default)]
    resources: bool,
    revision: u64,
    sha256: String,
    dependencies: BTreeSet<String>,
}

#[derive(Serialize, Deserialize)]
pub struct Resolution {
    version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    repository: Option<String>,
    direct: BTreeSet<String>,
    packages: BTreeMap<String, Package>,
}

fn valid_name(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-+_".contains(&b))
}

fn repository_url(document: &DocumentMut) -> Result<Option<String>> {
    let Some(value) = document.get("repository") else {
        return Ok(None);
    };
    let url = value
        .as_str()
        .context("repository must be an HTTPS URL")?
        .trim_end_matches('/');
    let host = url
        .strip_prefix("https://")
        .and_then(|rest| rest.split('/').next())
        .unwrap_or("");
    ensure!(
        !host.is_empty()
            && !url.contains(['@', '?', '#', '\\'])
            && !url.contains(char::is_whitespace),
        "expected an HTTPS TeX Live repository URL without credentials, query or fragment"
    );
    Ok(Some(url.to_owned()))
}

fn direct(document: &DocumentMut) -> Result<BTreeSet<String>> {
    let mut names = BTreeSet::new();
    if let Some(packages) = document.get("packages") {
        for value in packages.as_array().context("packages must be an array")? {
            let name = value.as_str().context("expected a package name")?;
            ensure!(valid_name(name), "invalid package name {name:?}");
            names.insert(name.to_owned());
        }
    }
    Ok(names)
}

fn manifest(root: &Path) -> Result<DocumentMut> {
    fs::read_to_string(root.join(MANIFEST))
        .context("cannot read Texium.toml")?
        .parse()
        .context("invalid Texium.toml")
}

fn cache_dir(root: &Path) -> PathBuf {
    root.join(".texium/packages")
}

fn write_atomic(root: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(root)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(root.join(name))?;
    Ok(())
}

impl Resolution {
    fn read(root: &Path) -> Result<Self> {
        let data =
            fs::read(root.join(LOCK)).context("cannot read Texium.lock; run texium update")?;
        let locked: Self = serde_json::from_slice(&data).context("invalid Texium.lock")?;
        ensure!(locked.version == 1, "unsupported Texium.lock version");
        let mut pending = locked.direct.clone();
        let mut visited = BTreeSet::new();
        while let Some(name) = pending.pop_first() {
            if visited.insert(name.clone()) {
                ensure!(valid_name(&name), "invalid package name {name:?}");
                let package = locked
                    .packages
                    .get(&name)
                    .context("incomplete Texium.lock")?;
                pending.extend(package.dependencies.iter().cloned());
            }
        }
        ensure!(
            visited.len() == locked.packages.len(),
            "unreachable packages in Texium.lock"
        );
        Ok(locked)
    }

    pub fn load(root: &Path) -> Result<Self> {
        let document = manifest(root)?;
        Self::from_manifest(root, &document)
    }

    fn from_manifest(root: &Path, document: &DocumentMut) -> Result<Self> {
        let names = direct(document)?;
        let locked = Self::read(root)?;
        ensure!(
            names == locked.direct && repository_url(document)? == locked.repository,
            "Texium.lock is stale; run texium update"
        );
        Ok(locked)
    }

    pub fn tree(&self) -> String {
        let mut lines = Vec::new();
        let mut shown = BTreeSet::new();
        let mut stack: Vec<_> = self.direct.iter().rev().map(|name| (name, 0)).collect();
        while let Some((name, depth)) = stack.pop() {
            let package = &self.packages[name];
            let first = shown.insert(name);
            let suffix = if first { "" } else { " (*)" };
            lines.push(format!(
                "{}{name} r{}{suffix}",
                "  ".repeat(depth),
                package.revision
            ));
            if first {
                stack.extend(
                    package
                        .dependencies
                        .iter()
                        .rev()
                        .map(|dep| (dep, depth + 1)),
                );
            }
        }
        lines.join("\n")
    }

    /// Restore missing packages from the same revisions and verify all cached bytes.
    pub fn sync(&self, root: &Path) -> Result<Vec<PathBuf>> {
        if self.packages.is_empty() {
            return Ok(Vec::new());
        }
        let cache = cache_dir(root);
        let mut repository = None;
        let mut paths = Vec::new();
        let shared = cache::shared()?;
        for (name, package) in &self.packages {
            let checksum = &package.sha256;
            cache::validate_checksum(checksum)?;
            if let Some(store) = &shared {
                if !cache.join(checksum).try_exists()? && store.join(checksum).try_exists()? {
                    cache::replicate(store, &cache, checksum)?;
                }
            }
            if !cache.join(checksum).try_exists()? {
                let repo = Repository::open(&mut repository, self.repository.as_deref(), root)?;
                ensure!(
                    repo.get(name)?.revision == package.revision,
                    "locked revision unavailable for {name}"
                );
                ensure!(
                    cache::install(&cache, repo, name, package.resources)? == package.sha256,
                    "repository contents differ for {name}"
                );
            }
            if let Some(store) = &shared {
                if !store.join(checksum).try_exists()? {
                    cache::replicate(&cache, store, checksum)?;
                }
            }
            paths.push(
                cache::verify(&cache, &package.sha256)
                    .with_context(|| format!("cannot verify {name}"))?,
            );
        }
        Ok(paths)
    }
}

/// Add a direct requirement while preserving existing pins, or refresh all pins on update.
pub fn resolve(root: &Path, add: Option<&str>) -> Result<Resolution> {
    resolve_request(root, add.map(Request::Package))
}

enum Request<'a> {
    Package(&'a str),
    File(&'a str),
    Initialize,
}

pub(crate) fn prepare_build(root: &Path) -> Result<bool> {
    if !root.join(MANIFEST).try_exists()? {
        return Ok(false);
    }
    let enabled = manifest(root)?
        .get("auto_install")
        .map(|item| item.as_bool().context("auto_install must be a boolean"))
        .transpose()?
        .unwrap_or(false);
    if enabled && !root.join(LOCK).try_exists()? {
        resolve_request(root, Some(Request::Initialize))?;
    }
    Ok(enabled)
}

pub(crate) fn install_missing(root: &Path, file: &str) -> Result<()> {
    resolve_request(root, Some(Request::File(file)))?;
    Ok(())
}

fn resolve_request(root: &Path, request: Option<Request<'_>>) -> Result<Resolution> {
    let state = root.join(".texium");
    fs::create_dir_all(&state)?;
    let guard = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(state.join("packages.lock"))?;
    guard.lock()?;
    let exists = root.join(MANIFEST).try_exists()?;
    ensure!(
        exists || matches!(request, Some(Request::Package(_))),
        "no Texium.toml; run texium add PACKAGE"
    );
    let mut document = if exists {
        manifest(root)?
    } else {
        DocumentMut::new()
    };
    let original = document.to_string();
    let mut names = direct(&document)?;
    let url = repository_url(&document)?;
    let mut repository = None;
    let owner;
    let add = match request {
        Some(Request::Package(name)) => Some(name),
        Some(Request::File(file)) => {
            let locked = Resolution::from_manifest(root, &document)?;
            owner = Repository::open(&mut repository, url.as_deref(), root)?.owner(file)?;
            ensure!(
                !locked.packages.contains_key(&owner),
                "{owner} already pinned but {file} is missing"
            );
            Some(owner.as_str())
        }
        Some(Request::Initialize) if root.join(LOCK).try_exists()? => {
            return Resolution::from_manifest(root, &document)
        }
        _ => None,
    };
    let mut changed = false;
    if let Some(name) = add {
        ensure!(valid_name(name), "invalid package name {name:?}");
        changed = names.insert(name.to_owned());
        if changed {
            if !document.contains_key("packages") {
                document["packages"] = toml_edit::value(Array::new());
            }
            document["packages"]
                .as_array_mut()
                .context("invalid package list")?
                .push(name);
        }
    }
    let mut locked = if add.is_some() && root.join(LOCK).try_exists()? {
        let old = Resolution::read(root)?;
        ensure!(
            old.repository == url,
            "repository changed; run texium update"
        );
        old.packages
    } else {
        BTreeMap::new()
    };
    let mut result = Resolution {
        version: 1,
        repository: url,
        direct: names.clone(),
        packages: BTreeMap::new(),
    };
    while let Some(name) = names.pop_first() {
        if result.packages.contains_key(&name) {
            continue;
        }
        ensure!(valid_name(&name), "unsupported dependency {name:?}");
        let package = if let Some(pin) = locked.remove(&name) {
            pin
        } else {
            let repo = Repository::open(&mut repository, result.repository.as_deref(), root)?;
            let entry = repo.get(&name)?;
            Package {
                resources: true,
                revision: entry.revision,
                sha256: cache::install(&cache_dir(root), repo, &name, true)?,
                dependencies: entry.dependencies.clone(),
            }
        };
        names.extend(package.dependencies.iter().cloned());
        result.packages.insert(name, package);
    }
    result.sync(root)?;
    let serialized = serde_json::to_string_pretty(&result)? + "\n";
    if changed {
        write_atomic(root, MANIFEST, document.to_string().as_bytes())?;
    }
    if let Err(error) = write_atomic(root, LOCK, serialized.as_bytes()) {
        if changed {
            if exists {
                write_atomic(root, MANIFEST, original.as_bytes())?;
            } else {
                fs::remove_file(root.join(MANIFEST))?;
            }
        }
        return Err(error.context("could not save Texium.lock"));
    }
    Ok(result)
}

/// Copy only the inputs selected by the manifest and its matching lockfile.
pub(crate) fn export(root: &Path, destination: &Path) -> Result<()> {
    if !root.join(MANIFEST).try_exists()? {
        return Ok(());
    }
    fs::copy(root.join(MANIFEST), destination.join(MANIFEST))?;
    fs::copy(root.join(LOCK), destination.join(LOCK))?;
    let resolution = Resolution::load(destination)?;
    resolution.sync(root)?;
    for package in resolution.packages.values() {
        cache::replicate(&cache_dir(root), &cache_dir(destination), &package.sha256)?;
    }
    Ok(())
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
    isolated: bool,
}

impl Environment {
    pub fn load(root: &Path) -> Result<Self> {
        let runtime = crate::runtime::Runtime::load(root)?;
        if !root.join(MANIFEST).try_exists()? {
            return Ok(Self {
                runtime,
                inputs: None,
                resources: BTreeMap::new(),
                isolated: false,
            });
        }
        let document = manifest(root)?;
        let isolated = document
            .get("isolated")
            .map(|value| value.as_bool().context("isolated must be a boolean"))
            .transpose()?
            .unwrap_or(false);
        let paths = Resolution::from_manifest(root, &document)?.sync(root)?;
        let mut resources = BTreeMap::new();
        for &(variable, subtree) in RESOURCES {
            let mut directories = vec![PathBuf::from(".")];
            for path in &paths {
                let directory = path.join("texmf-dist").join(subtree.trim_end_matches('/'));
                if directory.is_dir() {
                    let mut recursive = directory.into_os_string();
                    recursive.push("//");
                    directories.push(recursive.into());
                }
            }
            if directories.len() > 1 {
                if runtime.is_some() {
                    directories.push(PathBuf::new());
                } else {
                    directories
                        .extend(env::split_paths(&env::var_os(variable).unwrap_or_default()));
                }
                resources.insert(variable, env::join_paths(directories)?);
            }
        }
        let mut inputs = vec![PathBuf::from(".")];
        for path in paths {
            for subtree in ["latex", "generic"] {
                let directory = path.join("texmf-dist/tex").join(subtree);
                if directory.is_dir() {
                    let mut recursive = directory.into_os_string();
                    recursive.push("//");
                    inputs.push(recursive.into());
                }
            }
        }
        if !isolated {
            // An empty component asks Kpathsea to include distribution defaults.
            if runtime.is_some() {
                inputs.push(PathBuf::new());
            } else {
                inputs.extend(env::split_paths(
                    &env::var_os("TEXINPUTS").unwrap_or_default(),
                ));
            }
        }
        Ok(Self {
            resources,
            runtime,
            inputs: Some(env::join_paths(inputs)?),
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
