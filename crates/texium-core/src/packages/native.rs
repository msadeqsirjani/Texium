//! TeX Live .ARCH dependencies are supplied by the active installation.
//! Never extract executable files from a package archive or change PATH here.
use super::repository::{Repository, Source};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize)]
pub(super) struct Native {
    pub platform: String,
    pub revision: u64,
    pub files: BTreeSet<String>,
    pub sha256: String,
    pub tools_only: bool,
}

pub(super) struct Installation {
    root: PathBuf,
    bin: PathBuf,
    platform: String,
    local: Option<Repository>,
    system: bool,
}

// The installer stores its private helpers outside the public bin directory.
fn installer_helper(path: &str, platform: &str) -> bool {
    super::valid_name(platform)
        && ["lz4", "xz"]
            .iter()
            .any(|tool| path == format!("tlpkg/installer/{tool}/{tool}.{platform}"))
}

impl Installation {
    pub fn open<'a>(slot: &'a mut Option<Self>, project: &Path) -> Result<&'a mut Self> {
        if let Some(installation) = slot {
            return Ok(installation);
        }
        let runtime = crate::runtime::Runtime::load(project)?;
        let system = runtime.is_none();
        let bin = if let Some(runtime) = runtime {
            runtime.bin
        } else {
            let probe = format!("kpsewhich{}", env::consts::EXE_SUFFIX);
            let current = env::current_exe()?.canonicalize()?;
            env::split_paths(&env::var_os("PATH").unwrap_or_default())
                .find(|dir| {
                    let file = dir.join(&probe);
                    file.is_file() && file.canonicalize().is_ok_and(|path| path != current)
                })
                .context("native dependency requires a TeX Live runtime or kpsewhich on PATH")?
        }
        .canonicalize()?;
        let platform = bin
            .file_name()
            .and_then(|s| s.to_str())
            .context("invalid TeX Live platform")?
            .to_owned();
        let parent = bin.parent().context("missing TeX Live bin directory")?;
        ensure!(
            parent.ends_with("bin"),
            "expected TeX Live bin/<platform>, found {}",
            bin.display()
        );
        let root = parent.parent().context("missing TeX Live root")?.to_owned();
        Ok(slot.insert(Self {
            root,
            bin,
            platform,
            local: None,
            system,
        }))
    }

    pub fn collection(&mut self, name: &str) -> Result<super::collection::Collection> {
        let installed = Repository::open_local(&mut self.local, &self.root)?;
        super::collection::Collection::snapshot(installed, name, &self.platform)
    }

    pub fn bind(&mut self, repo: &Repository, name: &str, tools_only: bool) -> Result<Native> {
        // The installed database determines which executables belong to a package.
        let installed = if matches!(&repo.source, Source::Local(path) if path.canonicalize()? == self.root)
        {
            repo
        } else {
            Repository::open_local(&mut self.local, &self.root)?
        };
        let key = format!("{name}.{}", self.platform);
        let record = installed.binary(&key)?;
        let prefix = format!("bin/{}/", self.platform);
        let files = record
            .binaries
            .iter()
            .map(|path| {
                if name == "texlive.infra" && installer_helper(path, &self.platform) {
                    return Ok(path.clone());
                }
                path.strip_prefix(&prefix)
                    .map(str::to_owned)
                    .context("binary outside selected platform")
            })
            .collect::<Result<BTreeSet<_>>>()?;
        let revision = record.revision;
        let sha256 = self.digest(&files)?;
        Ok(Native {
            platform: self.platform.clone(),
            revision,
            files,
            sha256,
            tools_only,
        })
    }

    pub fn verify(&self, pin: &Native) -> Result<()> {
        ensure!(
            pin.platform == self.platform,
            "locked platform {} differs from {}; run texium update",
            pin.platform,
            self.platform
        );
        ensure!(
            self.digest(&pin.files)? == pin.sha256,
            "native tool checksum mismatch"
        );
        Ok(())
    }

    fn digest(&self, files: &BTreeSet<String>) -> Result<String> {
        ensure!(!files.is_empty(), "empty native tool list");
        let mut hash = Sha256::new();
        for name in files {
            let private = installer_helper(name, &self.platform);
            ensure!(
                private
                    || !name.contains(['/', '\\', ':'])
                        && !matches!(name.as_str(), "" | "." | ".."),
                "invalid native tool name {name:?}"
            );
            let base = if private { &self.root } else { &self.bin };
            let source = base
                .join(name)
                .canonicalize()
                .with_context(|| format!("missing native tool {name}"))?;
            // TeX Live lists its manual directory link alongside executable tools.
            if name == "man" && source == self.root.join("texmf-dist/doc/man") && source.is_dir() {
                hash.update(b"\0texmf-dist/doc/man\0");
                continue;
            }
            ensure!(
                source.starts_with(&self.root) && source.is_file(),
                "native tool {name} escapes the TeX Live installation"
            );
            // ConTeXt loads these companion files as data, not via PATH.
            let companion = matches!(name.as_str(), "context.lua" | "mtxrun.lua");
            if self.system && !companion && !private {
                let current = env::current_exe()?.canonicalize()?;
                let selected = env::split_paths(&env::var_os("PATH").unwrap_or_default())
                    .map(|dir| dir.join(name))
                    .filter(|path| path.is_file())
                    .filter_map(|path| path.canonicalize().ok())
                    .find(|path| *path != current);
                ensure!(selected.as_ref() == Some(&source),
                    "native tool {name} is shadowed on PATH; select a consistent TeX Live installation");
            }
            let mut file = fs::File::open(source)?;
            let metadata = file.metadata()?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                ensure!(
                    companion || metadata.permissions().mode() & 0o111 != 0,
                    "native tool {name} is not executable"
                );
            }
            hash.update((name.len() as u64).to_be_bytes());
            hash.update(name.as_bytes());
            hash.update(metadata.len().to_be_bytes());
            ensure!(
                std::io::copy(&mut file, &mut hash)? == metadata.len(),
                "native tool changed while reading"
            );
        }
        Ok(format!("{:x}", hash.finalize()))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn private_helpers_require_exact_platform_paths() {
        assert!(installer_helper("tlpkg/installer/xz/xz.test", "test"));
        assert!(!installer_helper("tlpkg/installer/xz/xz.foreign", "test"));
        assert!(!installer_helper("tlpkg/installer/xz/../xz.test", "test"));
        assert!(!installer_helper(
            "tlpkg/installer/xz/xz.../other",
            "../other"
        ));
    }

    #[test]
    fn companion_files_are_hashed_and_manual_links_are_confined() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let bin = root.join("bin/test");
        fs::create_dir_all(&bin)?;
        fs::create_dir_all(root.join("texmf-dist/doc/man"))?;
        symlink("../../texmf-dist/doc/man", bin.join("man"))?;
        fs::write(bin.join("context.lua"), "first")?;
        let installation = Installation {
            root,
            bin: bin.clone(),
            platform: "test".into(),
            local: None,
            system: false,
        };
        let files = BTreeSet::from(["context.lua".into(), "man".into()]);
        let digest = installation.digest(&files)?;
        fs::write(bin.join("context.lua"), "second")?;
        assert_ne!(digest, installation.digest(&files)?);
        fs::remove_file(bin.join("man"))?;
        symlink("../../texmf-dist/doc", bin.join("man"))?;
        assert!(installation.digest(&files).is_err());
        fs::write(bin.join("tool"), "non-executable")?;
        assert!(installation
            .digest(&BTreeSet::from(["tool".into()]))
            .is_err());
        Ok(())
    }
}
