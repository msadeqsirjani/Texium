use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use super::repository::Repository;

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
        let bytes = fs::read(root.join(&path))?;
        hash.update((path.len() as u64).to_be_bytes());
        hash.update(path.as_bytes());
        hash.update((bytes.len() as u64).to_be_bytes());
        hash.update(bytes);
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub(super) fn verify(cache: &Path, checksum: &str) -> Result<PathBuf> {
    ensure!(
        checksum.len() == 64 && checksum.bytes().all(|b| b.is_ascii_hexdigit()),
        "invalid package checksum"
    );
    let path = cache.join(checksum);
    ensure!(
        digest(&path).with_context(|| format!("cannot read cached package {}", path.display()))?
            == checksum,
        "checksum mismatch in {}",
        path.display()
    );
    Ok(path)
}

pub(super) fn install(cache: &Path, repository: &Repository, name: &str) -> Result<String> {
    let entry = repository.get(name)?;
    fs::create_dir_all(cache)?;
    let stage = tempfile::tempdir_in(cache)?;
    for file in &entry.files {
        let target = stage.path().join(file);
        fs::create_dir_all(target.parent().context("missing package directory")?)?;
        fs::copy(repository.root.join(file), target)
            .with_context(|| format!("cannot install {file}"))?;
    }
    let checksum = digest(stage.path())?;
    let destination = cache.join(&checksum);
    if let Err(error) = fs::rename(stage.path(), &destination) {
        if !destination.exists() {
            return Err(error.into());
        }
        verify(cache, &checksum)?;
    }
    Ok(checksum)
}
