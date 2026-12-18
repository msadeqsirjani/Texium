use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use super::repository::{Repository, Source};

fn list_files(root: &Path, relative: &Path, files: &mut BTreeSet<String>) -> Result<()> {
    for child in fs::read_dir(root.join(relative))? {
        let child = child?;
        let kind = child.file_type()?;
        let path = relative.join(child.file_name());
        if kind.is_dir() {
            list_files(root, &path, files)?;
        } else {
            ensure!(kind.is_file(), "unexpected cache entry {}", path.display());
            files.insert(
                path.to_str()
                    .context("invalid cache file name")?
                    .replace('\\', "/"),
            );
        }
    }
    Ok(())
}

// Length prefixes make the representation independent of file boundaries.
fn digest(root: &Path) -> Result<String> {
    let mut files = BTreeSet::new();
    list_files(root, Path::new(""), &mut files)?;
    let mut hash = Sha256::new();
    for path in files {
        let mut file = fs::File::open(root.join(&path))?;
        let size = file.metadata()?.len();
        hash.update((path.len() as u64).to_be_bytes());
        hash.update(path.as_bytes());
        hash.update(size.to_be_bytes());
        ensure!(
            std::io::copy(&mut file, &mut hash)? == size,
            "file size changed during verification"
        );
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub(super) fn validate_checksum(checksum: &str) -> Result<()> {
    ensure!(
        checksum.len() == 64 && checksum.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid package checksum"
    );
    Ok(())
}

pub(super) fn verify(cache: &Path, checksum: &str) -> Result<PathBuf> {
    validate_checksum(checksum)?;
    let path = cache.join(checksum);
    ensure!(
        path.symlink_metadata()?.is_dir(),
        "invalid cached package directory"
    );
    ensure!(
        digest(&path).with_context(|| format!("cannot read cached package {}", path.display()))?
            == checksum,
        "checksum mismatch in {}",
        path.display()
    );
    Ok(path)
}

pub(super) fn install(
    cache: &Path,
    repository: &Repository,
    name: &str,
    pin: Option<&super::Package>,
) -> Result<String> {
    let mut entry = repository.get(name)?.clone();
    if let Some(pin) = pin {
        entry.files.retain(|file| {
            (pin.resources || file.starts_with("texmf-dist/tex/"))
                && (pin.engine_inputs || !super::environment::engine_input(file))
                && super::environment::additional_tree(file)
                    .is_none_or(|tree| pin.additional_trees.contains(tree))
        });
        ensure!(
            !entry.files.is_empty(),
            "no matching files for pinned package {name}"
        );
    }
    fs::create_dir_all(cache)?;
    let stage = tempfile::tempdir_in(cache)?;
    match &repository.source {
        Source::Remote(url) => super::remote::install(url, name, &entry, stage.path())?,
        Source::Local(root) => {
            let root = root.canonicalize()?;
            for file in &entry.files {
                let source = root
                    .join(file)
                    .canonicalize()
                    .with_context(|| format!("cannot locate {file}"))?;
                ensure!(
                    source.starts_with(&root) && source.is_file(),
                    "expected a regular file inside the repository: {file}"
                );
                let target = stage.path().join(file);
                fs::create_dir_all(target.parent().context("missing package directory")?)?;
                fs::copy(source, target).with_context(|| format!("cannot install {file}"))?;
            }
        }
    }
    let checksum = digest(stage.path())?;
    if let Some(pin) = pin {
        ensure!(
            checksum == pin.sha256,
            "repository contents differ for {name}"
        );
    }
    publish(stage, cache, &checksum)?;
    Ok(checksum)
}

fn publish(stage: tempfile::TempDir, cache: &Path, checksum: &str) -> Result<()> {
    let destination = cache.join(checksum);
    if let Err(error) = fs::rename(stage.path(), &destination) {
        if !destination.exists() {
            return Err(error.into());
        }
        verify(cache, checksum)?;
    }
    Ok(())
}

pub(super) fn shared() -> Result<Option<PathBuf>> {
    if let Some(directory) = env::var_os("TEXIUM_CACHE_DIR") {
        let directory = PathBuf::from(directory);
        ensure!(directory.is_absolute(), "TEXIUM_CACHE_DIR must be absolute");
        fs::create_dir_all(&directory)?;
        return Ok(Some(directory));
    }
    let base = env::var_os("XDG_CACHE_HOME")
        .or_else(|| env::var_os("LOCALAPPDATA"))
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache")));
    // Read-only home directories can still use the project cache.
    Ok(base
        .map(|path| path.join("texium/packages"))
        .filter(|path| path.is_absolute() && fs::create_dir_all(path).is_ok()))
}

/// Copy through a staging directory so project edits cannot affect other projects.
pub(super) fn replicate(source: &Path, destination: &Path, checksum: &str) -> Result<()> {
    validate_checksum(checksum)?;
    if destination.join(checksum).try_exists()? {
        verify(destination, checksum)?;
        return Ok(());
    }
    let root = verify(source, checksum)?;
    fs::create_dir_all(destination)?;
    let stage = tempfile::tempdir_in(destination)?;
    let mut files = BTreeSet::new();
    list_files(&root, Path::new(""), &mut files)?;
    for path in files {
        let target = stage.path().join(&path);
        fs::create_dir_all(target.parent().context("missing package directory")?)?;
        fs::copy(root.join(path), target)?;
    }
    ensure!(
        digest(stage.path())? == checksum,
        "package changed during copy"
    );
    publish(stage, destination, checksum)
}
