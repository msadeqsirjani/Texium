//! Locked TeX package resolution and installation.
mod cache;
mod collection;
mod environment;
use crate::Engine;
pub use environment::{is_legacy_format, Environment};
mod native;
mod remote;
mod repository;

use anyhow::{ensure, Context, Result};
use repository::Repository;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use toml_edit::{Array, DocumentMut};

const MANIFEST: &str = "Texium.toml";
const LOCK: &str = "Texium.lock";

#[derive(Serialize, Deserialize)]
struct Package {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    native: Option<native::Native>,
    // Older pins hashed only latex and generic inputs.
    #[serde(default)]
    resources: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    engine_inputs: bool,
    // Further input trees are tracked by prefix so old pins keep their exact file set.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    additional_trees: BTreeSet<String>,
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
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    collections: BTreeMap<String, collection::Collection>,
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
    let document: DocumentMut = fs::read_to_string(root.join(MANIFEST))
        .context("cannot read Texium.toml")?
        .parse()
        .context("invalid Texium.toml")?;
    configured_engine(&document)?;
    for name in ["isolated", "auto_install"] {
        if let Some(value) = document.get(name) {
            ensure!(value.is_bool(), "{name} must be a boolean");
        }
    }
    Ok(document)
}

fn configured_engine(document: &DocumentMut) -> Result<Option<Engine>> {
    document
        .get("engine")
        .map(|value| {
            value
                .as_str()
                .context("engine must be a string")?
                .parse()
                .map_err(anyhow::Error::msg)
        })
        .transpose()
}

pub(crate) fn project_engine(root: &Path) -> Result<Engine> {
    if !root.join(MANIFEST).try_exists()? {
        return Ok(Engine::default());
    }
    Ok(configured_engine(&manifest(root)?)?.unwrap_or_default())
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

impl Package {
    fn tools_only(&self) -> bool {
        self.native.as_ref().is_some_and(|pin| pin.tools_only)
    }
}

impl Resolution {
    // Older clients must not silently ignore verification of native dependencies.
    fn format_version(&self) -> u32 {
        if !self.collections.is_empty() {
            return 3;
        }
        if self
            .packages
            .values()
            .any(|package| package.native.is_some())
        {
            2
        } else {
            1
        }
    }

    fn read(root: &Path) -> Result<Self> {
        let data =
            fs::read(root.join(LOCK)).context("cannot read Texium.lock; run texium update")?;
        let locked: Self = serde_json::from_slice(&data).context("invalid Texium.lock")?;
        ensure!(
            locked.version == locked.format_version(),
            "unsupported or inconsistent Texium.lock version"
        );
        let mut pending = locked.direct.clone();
        let mut visited = BTreeSet::new();
        while let Some(name) = pending.pop_first() {
            if visited.insert(name.clone()) {
                ensure!(valid_name(&name), "invalid package name {name:?}");
                if locked.collections.contains_key(&name) {
                    continue;
                }
                let package = locked
                    .packages
                    .get(&name)
                    .context("incomplete Texium.lock")?;
                pending.extend(package.dependencies.iter().cloned());
            }
        }
        ensure!(
            visited.len() == locked.packages.len() + locked.collections.len(),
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
        locked.check_isolation(document)?;
        Ok(locked)
    }

    fn check_isolation(&self, document: &DocumentMut) -> Result<()> {
        ensure!(
            self.collections.is_empty()
                || document.get("isolated").and_then(|v| v.as_bool()) != Some(true),
            "isolated projects cannot use distribution collections"
        );
        Ok(())
    }

    pub fn tree(&self) -> String {
        let mut lines = Vec::new();
        let mut shown = BTreeSet::new();
        let mut stack: Vec<_> = self.direct.iter().rev().map(|name| (name, 0)).collect();
        while let Some((name, depth)) = stack.pop() {
            if let Some(pin) = self.collections.get(name) {
                lines.push(format!(
                    "{}{name} (runtime collection, {} records)",
                    "  ".repeat(depth),
                    pin.revisions.len()
                ));
                continue;
            }
            let package = &self.packages[name];
            let first = shown.insert(name);
            let suffix = if first { "" } else { " (*)" };
            lines.push(format!(
                "{}{name} r{}{suffix}",
                "  ".repeat(depth),
                package.revision
            ));
            if let Some(pin) = &package.native {
                lines.push(format!(
                    "{}{name}.{} r{} (runtime)",
                    "  ".repeat(depth + 1),
                    pin.platform,
                    pin.revision
                ));
            }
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
        let mut installation = None;
        for (name, pin) in &self.collections {
            let actual = native::Installation::open(&mut installation, root)?.collection(name)?;
            ensure!(
                &actual == pin,
                "installed collection {name} changed; run texium update"
            );
        }
        if self.packages.is_empty() {
            return Ok(Vec::new());
        }
        let cache = cache_dir(root);
        let mut repository = None;
        let mut paths = Vec::new();
        for (name, package) in &self.packages {
            if let Some(pin) = &package.native {
                native::Installation::open(&mut installation, root)?
                    .verify(pin)
                    .with_context(|| format!("cannot verify native dependency of {name}"))?;
                ensure!(
                    !pin.tools_only || pin.sha256 == package.sha256,
                    "inconsistent tool pin for {name}"
                );
            }
        }
        let shared = cache::shared()?;
        for (name, package) in &self.packages {
            if package.tools_only() {
                continue;
            }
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
                cache::install(&cache, repo, name, Some(package))?;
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
    File(&'a str, Engine),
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

pub(crate) fn install_missing(root: &Path, file: &str, engine: Engine) -> Result<()> {
    resolve_request(root, Some(Request::File(file, engine)))?;
    Ok(())
}

fn dependency_path(parents: &BTreeMap<String, String>, name: &str) -> String {
    let mut chain = vec![name];
    let mut current = name;
    while let Some(parent) = parents.get(current) {
        chain.push(parent);
        current = parent;
    }
    chain.reverse();
    format!("cannot resolve {}", chain.join(" -> "))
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
        Some(Request::File(file, engine)) => {
            let locked = Resolution::from_manifest(root, &document)?;
            owner = Repository::open(&mut repository, url.as_deref(), root)?.owner(file, engine)?;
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
    let mut previous_collections = BTreeMap::new();
    let mut locked = if add.is_some() && root.join(LOCK).try_exists()? {
        let old = Resolution::read(root)?;
        ensure!(
            old.repository == url,
            "repository changed; run texium update"
        );
        previous_collections = old.collections;
        old.packages
    } else {
        BTreeMap::new()
    };
    let mut result = Resolution {
        version: 1,
        repository: url,
        direct: names.clone(),
        packages: BTreeMap::new(),
        collections: BTreeMap::new(),
    };
    // Resolve every edge before downloading archives or writing the package cache.
    let mut installs = BTreeMap::new();
    let mut installation = None;
    let mut parents = BTreeMap::new();
    while let Some(name) = names.pop_first() {
        if result.collections.contains_key(&name)
            || result.packages.contains_key(&name)
            || installs.contains_key(&name)
        {
            continue;
        }
        ensure!(valid_name(&name), "unsupported dependency {name:?}");
        if let Some(pin) = previous_collections.remove(&name) {
            result.collections.insert(name, pin);
            continue;
        }
        let dependencies = if let Some(pin) = locked.remove(&name) {
            &result
                .packages
                .entry(name.clone())
                .or_insert(pin)
                .dependencies
        } else {
            let repo = Repository::open(&mut repository, result.repository.as_deref(), root)?;
            if repo.collections.contains_key(&name) {
                let pin = native::Installation::open(&mut installation, root)?
                    .collection(&name)
                    .with_context(|| dependency_path(&parents, &name))?;
                result.collections.insert(name, pin);
                continue;
            }
            let entry = repo
                .get(&name)
                .with_context(|| dependency_path(&parents, &name))?;
            let native = if entry.needs_binary {
                Some(
                    native::Installation::open(&mut installation, root)?
                        .bind(repo, &name, entry.files.is_empty())
                        .with_context(|| dependency_path(&parents, &name))?,
                )
            } else {
                None
            };
            installs.insert(name.clone(), native);
            &entry.dependencies
        };
        for dependency in dependencies {
            if !result.direct.contains(dependency) {
                parents
                    .entry(dependency.clone())
                    .or_insert_with(|| name.clone());
            }
            names.insert(dependency.clone());
        }
    }
    result.check_isolation(&document)?;
    if let Some(repo) = repository {
        let cache = cache_dir(root);
        for (name, native) in installs {
            let entry = repo.get(&name)?;
            let package = Package {
                resources: true,
                additional_trees: entry
                    .files
                    .iter()
                    .filter_map(|path| environment::additional_tree(path).map(str::to_owned))
                    .collect(),
                engine_inputs: entry
                    .files
                    .iter()
                    .any(|path| environment::engine_input(path)),
                revision: entry.revision,
                sha256: match &native {
                    Some(pin) if pin.tools_only => pin.sha256.clone(),
                    _ => cache::install(&cache, &repo, &name, None)?,
                },
                native,
                dependencies: entry.dependencies.clone(),
            };
            result.packages.insert(name, package);
        }
    }
    result.version = result.format_version();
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
    for package in resolution.packages.values().filter(|pin| !pin.tools_only()) {
        cache::replicate(&cache_dir(root), &cache_dir(destination), &package.sha256)?;
    }
    Ok(())
}
