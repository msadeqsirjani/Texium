use anyhow::{ensure, Result};
use sha2::{Digest, Sha256};
use std::path::{Component, Path};
use std::{fs, io};

/// Hash the relative layout, file bytes and link targets in a stable order.
pub(super) fn snapshot(root: &Path, copy_to: Option<&Path>) -> Result<String> {
    let mut hash = Sha256::new();
    visit(root, Path::new(""), copy_to, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn visit(root: &Path, relative: &Path, copy_to: Option<&Path>, hash: &mut Sha256) -> Result<()> {
    let mut children = fs::read_dir(root.join(relative))?.collect::<io::Result<Vec<_>>>()?;
    children.sort_by_key(|child| child.file_name());
    for child in children {
        let path = relative.join(child.file_name());
        let kind = child.file_type()?;
        let destination = copy_to.map(|base| base.join(&path));
        let name = path.as_os_str().as_encoded_bytes();
        hash.update((name.len() as u64).to_be_bytes());
        hash.update(name);
        if kind.is_dir() {
            hash.update(b"d");
            if let Some(target) = destination {
                fs::create_dir(target)?;
            }
            visit(root, &path, copy_to, hash)?;
        } else if kind.is_symlink() {
            let link = fs::read_link(child.path())?;
            let mut depth = relative.components().count();
            for component in link.components() {
                match component {
                    Component::Normal(_) => depth += 1,
                    Component::CurDir => (),
                    Component::ParentDir if depth > 0 => depth -= 1,
                    _ => anyhow::bail!("non-portable link {}", path.display()),
                }
            }
            let bytes = link.as_os_str().as_encoded_bytes();
            hash.update(b"l");
            hash.update((bytes.len() as u64).to_be_bytes());
            hash.update(bytes);
            if let Some(target) = destination {
                #[cfg(unix)]
                std::os::unix::fs::symlink(link, target)?;
                #[cfg(windows)]
                std::os::windows::fs::symlink_file(link, target)?;
            }
        } else {
            ensure!(
                kind.is_file(),
                "unsupported runtime entry {}",
                path.display()
            );
            hash.update(b"f");
            let source = child.path();
            let file = if let Some(target) = destination {
                fs::copy(&source, &target)?;
                target
            } else {
                source
            };
            let mut input = fs::File::open(file)?;
            let size = input.metadata()?.len();
            hash.update(size.to_be_bytes());
            ensure!(
                io::copy(&mut input, hash)? == size,
                "runtime changed during verification"
            );
        }
    }
    Ok(())
}
