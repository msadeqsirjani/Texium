//! Portable TeX Live installation and project selection.
mod install;
mod tree;

use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

const LOCK: &str = "Texium.runtime.lock";

#[derive(Serialize, Deserialize, PartialEq, Eq, Clone)]
struct Pin {
    version: u32,
    platform: String,
    sha256: String,
}

#[derive(Serialize, Deserialize)]
struct Selection {
    #[serde(flatten)]
    current: Pin,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    previous: Option<Pin>,
}

impl Selection {
    fn read(lock: &Path) -> Result<Self> {
        let selection: Self =
            serde_json::from_slice(&fs::read(lock)?).context("invalid Texium.runtime.lock")?;
        for pin in std::iter::once(&selection.current).chain(&selection.previous) {
            ensure!(
                pin.version == 1
                    && pin.sha256.len() == 64
                    && pin.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
                "invalid runtime pin"
            );
        }
        Ok(selection)
    }

    fn save(&self, project: &Path) -> Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(project)?;
        serde_json::to_writer_pretty(&mut file, self)?;
        writeln!(file)?;
        file.as_file().sync_all()?;
        file.persist(project.join(LOCK))?;
        Ok(())
    }
}

pub struct Runtime {
    pub root: PathBuf,
    pub(crate) bin: PathBuf,
    cache: PathBuf,
    pin: Pin,
}

fn bin_directory(root: &Path) -> Result<PathBuf> {
    let mut dirs = fs::read_dir(root.join("bin"))?.collect::<std::io::Result<Vec<_>>>()?;
    dirs.retain(|entry| entry.path().is_dir());
    ensure!(
        dirs.len() == 1,
        "expected a portable TeX Live tree for one platform"
    );
    Ok(dirs[0].path())
}

fn validate(root: &Path) -> Result<PathBuf> {
    let bin = bin_directory(root)?;
    for name in [
        "latexmk",
        "pdflatex",
        "xelatex",
        "lualatex",
        "kpsewhich",
        "bibtex",
    ] {
        ensure!(
            bin.join(format!("{name}{}", env::consts::EXE_SUFFIX))
                .is_file(),
            "runtime missing {name}"
        );
    }
    for name in [
        "tlpkg/texlive.tlpdb",
        "texmf-dist/fonts",
        "texmf-var/web2c/pdftex/pdflatex.fmt",
        "texmf-var/web2c/xetex/xelatex.fmt",
        "texmf-var/web2c/luahbtex/lualatex.fmt",
    ] {
        ensure!(root.join(name).exists(), "runtime missing {name}");
    }
    Ok(bin)
}

impl Runtime {
    pub fn load(project: &Path) -> Result<Option<Self>> {
        let lock = project.join(LOCK);
        if !lock.try_exists()? {
            return Ok(None);
        }
        let pin = Selection::read(&lock)?.current;
        let state = project.canonicalize()?.join(".texium");
        let root = state.join("runtimes").join(&pin.sha256);
        let bin = validate(&root)
            .context("locked TeX runtime unavailable; restore it with texium runtime import")?;
        ensure!(
            bin.file_name() == Some(std::ffi::OsStr::new(&pin.platform)),
            "runtime platform mismatch"
        );
        let cache = state.join("runtime-cache").join(&pin.sha256);
        Ok(Some(Self {
            root,
            bin,
            cache,
            pin,
        }))
    }

    pub fn verify(&self) -> Result<()> {
        ensure!(
            tree::snapshot(&self.root, None)? == self.pin.sha256,
            "runtime checksum mismatch"
        );
        Ok(())
    }

    pub fn export(&self, destination: &Path) -> Result<()> {
        ensure!(
            !destination.try_exists()?,
            "export destination already exists"
        );
        let parent = destination
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."))
            .canonicalize()?;
        ensure!(
            !parent.starts_with(&self.root),
            "cannot export inside the runtime"
        );
        let stage = tempfile::tempdir_in(parent)?;
        ensure!(
            tree::snapshot(&self.root, Some(stage.path()))? == self.pin.sha256,
            "runtime checksum mismatch"
        );
        fs::rename(stage.path(), destination)?;
        Ok(())
    }

    pub fn apply(&self, command: &mut Command) -> Result<()> {
        fs::create_dir_all(&self.cache)?;
        for (key, _) in env::vars_os() {
            let name = key.to_string_lossy().to_ascii_uppercase();
            if name.starts_with("TEXMF")
                || name.starts_with("TEXINPUTS")
                || matches!(
                    name.as_str(),
                    "TEXFORMATS"
                        | "TFMFONTS"
                        | "TEXFONTS"
                        | "T1FONTS"
                        | "OPENTYPEFONTS"
                        | "TTFONTS"
                        | "VFFONTS"
                        | "ENCFONTS"
                        | "AFMFONTS"
                        | "CMAPFONTS"
                        | "INDEXSTYLE"
                        | "TEXFONTMAPS"
                        | "MISCFONTS"
                        | "BIBINPUTS"
                        | "BSTINPUTS"
                        | "LUAINPUTS"
                        | "TEXMFCNF"
                        | "TEXCONFIG"
                        | "VARTEXFONTS"
                        | "TEXPOOL"
                )
            {
                command.env_remove(key);
            }
        }
        let mut paths = vec![self.bin.clone()];
        #[cfg(unix)]
        paths.extend([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
        #[cfg(windows)]
        if let Some(system) = env::var_os("SystemRoot") {
            paths.push(PathBuf::from(system).join("System32"));
        }
        command
            .env("PATH", env::join_paths(paths)?)
            .env(
                "TEXMFCNF",
                env::join_paths([self.root.clone(), self.root.join("texmf-dist/web2c")])?,
            )
            .env("TEXMFVAR", &self.cache)
            .env("TEXMFCACHE", &self.cache)
            .env("TEXMFHOME", self.root.join("texmf-local"));
        Ok(())
    }
}

/// Publish a self-contained build environment without including document sources.
pub fn export_environment(project: &Path, destination: &Path, executable: &Path) -> Result<()> {
    let runtime = Runtime::load(project)?.context("run texium runtime install before exporting")?;
    ensure!(
        !destination.try_exists()?,
        "export destination already exists"
    );
    let parent = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
        .canonicalize()?;
    ensure!(
        !parent.starts_with(project.canonicalize()?.join(".texium")),
        "export destination must be outside .texium"
    );
    let stage = tempfile::tempdir_in(parent)?;
    let root = stage.path();
    let store = root.join(".texium/runtimes");
    fs::create_dir_all(&store)?;
    runtime.export(&store.join(&runtime.pin.sha256))?;
    let mut lock = fs::File::create_new(root.join(LOCK))?;
    serde_json::to_writer_pretty(&mut lock, &runtime.pin)?;
    writeln!(lock)?;
    drop(lock);
    crate::packages::export(project, root)?;
    fs::copy(
        executable,
        root.join(format!("texium{}", env::consts::EXE_SUFFIX)),
    )?;
    fs::rename(root, destination)?;
    Ok(())
}

pub(crate) fn texlive_root() -> Result<PathBuf> {
    if let Some(path) = env::var_os("TEXIUM_TEXLIVE_ROOT") {
        ensure!(!path.is_empty(), "empty TEXIUM_TEXLIVE_ROOT");
        return Ok(path.into());
    }
    let output = Command::new("kpsewhich")
        .arg("-var-value=TEXMFROOT")
        .output()
        .context("could not run kpsewhich; set TEXIUM_TEXLIVE_ROOT")?;
    let path = std::str::from_utf8(&output.stdout)?.trim();
    ensure!(
        output.status.success() && !path.is_empty(),
        "could not locate TeX Live"
    );
    Ok(PathBuf::from(path))
}

/// Snapshot a local installation without modifying the source or upgrading existing pins.
pub fn migrate_texlive(project: &Path) -> Result<Runtime> {
    let source = texlive_root()?;
    provision(project, Some(&source))
        .with_context(|| format!("cannot migrate TeX Live from {}", source.display()))
}

/// Stage and verify a complete tree before selecting it for this project.
pub fn provision(project: &Path, source: Option<&Path>) -> Result<Runtime> {
    select(project, source, false)
}

pub fn upgrade(project: &Path, source: Option<&Path>) -> Result<Runtime> {
    select(project, source, true)
}

fn lock_store(store: &Path) -> Result<fs::File> {
    fs::create_dir_all(store)?;
    let guard = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(store.join(".lock"))?;
    guard.lock()?;
    Ok(guard)
}

pub fn rollback(project: &Path) -> Result<Runtime> {
    let store = project.join(".texium/runtimes");
    let _guard = lock_store(&store)?;
    let mut selection = Selection::read(&project.join(LOCK))?;
    let previous = selection
        .previous
        .as_mut()
        .context("no previous runtime available")?;
    let tree = store.join(&previous.sha256);
    let bin = validate(&tree)?;
    ensure!(
        previous.platform == selection.current.platform
            && bin.file_name() == Some(std::ffi::OsStr::new(&previous.platform)),
        "runtime platform mismatch"
    );
    ensure!(
        tree::snapshot(&tree, None)? == previous.sha256,
        "previous runtime is damaged"
    );
    std::mem::swap(previous, &mut selection.current);
    selection.save(project)?;
    Runtime::load(project)?.context("failed to activate previous runtime")
}

fn select(project: &Path, source: Option<&Path>, upgrade: bool) -> Result<Runtime> {
    let project = project.canonicalize()?;
    let store = project.join(".texium/runtimes");
    let _guard = lock_store(&store)?;
    let lock = project.join(LOCK);
    let old = lock
        .try_exists()?
        .then(|| Selection::read(&lock))
        .transpose()?;
    ensure!(
        !upgrade || old.is_some(),
        "run texium runtime install first"
    );
    if source.is_none() && old.is_some() && !upgrade {
        let runtime = Runtime::load(&project)?.context("missing runtime")?;
        runtime.verify()?;
        return Ok(runtime);
    }
    let stage = tempfile::tempdir_in(&store)?;
    let root = stage.path().join("runtime");
    let sha256 = if let Some(source) = source {
        let source = source.canonicalize()?;
        ensure!(
            !store.starts_with(&source),
            "cannot import a parent of the runtime store"
        );
        validate(&source)?;
        fs::create_dir(&root)?;
        tree::snapshot(&source, Some(&root))?
    } else {
        install::bootstrap(&root)?;
        tree::snapshot(&root, None)?
    };
    let bin = validate(&root)?;
    let platform = bin
        .file_name()
        .and_then(|name| name.to_str())
        .context("invalid runtime platform")?
        .to_owned();
    let pin = Pin {
        version: 1,
        platform,
        sha256,
    };
    let previous = match old {
        Some(old) if old.current == pin => old.previous,
        Some(old) => {
            ensure!(upgrade, "runtime differs from Texium.runtime.lock");
            ensure!(
                old.current.platform == pin.platform,
                "runtime platform mismatch"
            );
            Some(old.current)
        }
        None => None,
    };
    let destination = store.join(&pin.sha256);
    if destination.try_exists()? {
        if tree::snapshot(&destination, None).ok().as_ref() != Some(&pin.sha256) {
            // Keep a damaged tree for recovery if replacing it is interrupted.
            let backup = tempfile::Builder::new()
                .prefix("damaged-")
                .tempdir_in(&store)?
                .keep()
                .join("runtime");
            fs::rename(&destination, &backup)?;
            if let Err(error) = fs::rename(&root, &destination) {
                fs::rename(backup, destination)?;
                return Err(error.into());
            }
        }
    } else {
        fs::rename(&root, destination)?;
    }
    Selection {
        current: pin,
        previous,
    }
    .save(&project)?;
    Runtime::load(&project)?.context("could not activate runtime")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(root: &Path) -> Result<()> {
        let bin = root.join("bin/test");
        fs::create_dir_all(&bin)?;
        for name in [
            "latexmk",
            "pdflatex",
            "xelatex",
            "lualatex",
            "kpsewhich",
            "bibtex",
        ] {
            fs::write(bin.join(format!("{name}{}", env::consts::EXE_SUFFIX)), name)?;
        }
        fs::create_dir_all(root.join("texmf-dist/fonts"))?;
        for path in [
            "tlpkg/texlive.tlpdb",
            "texmf-var/web2c/pdftex/pdflatex.fmt",
            "texmf-var/web2c/xetex/xelatex.fmt",
            "texmf-var/web2c/luahbtex/lualatex.fmt",
        ] {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap())?;
            fs::write(file, path)?;
        }
        Ok(())
    }

    #[test]
    fn environment_export_is_atomic_and_excludes_document_sources() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let source = temp.path().join("source");
        fixture(&source)?;
        let project = temp.path().join("paper");
        fs::create_dir(&project)?;
        provision(&project, Some(&source))?;
        let executable = project.join("cli");
        fs::write(&executable, "binary")?;
        fs::write(project.join("main.tex"), "private document")?;
        fs::write(project.join("Texium.toml"), "packages = []")?;
        let kit = temp.path().join("kit");
        assert!(export_environment(&project, &kit, &executable).is_err());
        assert!(!kit.exists());
        fs::write(
            project.join("Texium.lock"),
            r#"{"version":1,"direct":[],"packages":{}}"#,
        )?;
        export_environment(&project, &kit, &executable)?;
        assert!(!kit.join("main.tex").exists());
        assert!(kit
            .join(format!("texium{}", env::consts::EXE_SUFFIX))
            .is_file());
        assert!(export_environment(&project, &kit, &executable).is_err());
        crate::packages::Resolution::load(&kit)?;
        Runtime::load(&kit)?.unwrap().verify()
    }

    #[test]
    fn upgrade_rollback_and_repair_preserve_the_selected_pin() -> Result<()> {
        let project = tempfile::tempdir()?;
        let source = project.path().join("source");
        fixture(&source)?;
        let first = provision(project.path(), Some(&source))?;
        fs::write(source.join("texmf-dist/fonts/new.tfm"), "new")?;
        let next = upgrade(project.path(), Some(&source))?;
        assert_ne!(next.root, first.root);
        assert_eq!(rollback(project.path())?.root, first.root);
        fs::write(next.root.join("texmf-dist/fonts/new.tfm"), "damaged")?;
        assert!(rollback(project.path()).is_err());
        assert_eq!(Runtime::load(project.path())?.unwrap().root, first.root);
        upgrade(project.path(), Some(&source))?.verify()?;
        Ok(())
    }

    #[test]
    fn rollback_rejects_inconsistent_platform_before_changing_lock() -> Result<()> {
        let project = tempfile::tempdir()?;
        let source = project.path().join("source");
        fixture(&source)?;
        provision(project.path(), Some(&source))?;
        fs::write(source.join("texmf-dist/fonts/new.tfm"), "new")?;
        let active = upgrade(project.path(), Some(&source))?;
        let lock = project.path().join(LOCK);
        let mut selection = Selection::read(&lock)?;
        selection.previous.as_mut().unwrap().platform = "other".into();
        selection.save(project.path())?;
        let before = fs::read(&lock)?;
        assert!(rollback(project.path()).is_err());
        assert_eq!(before, fs::read(lock)?);
        assert_eq!(active.root, Runtime::load(project.path())?.unwrap().root);
        Ok(())
    }

    #[test]
    fn snapshot_survives_relocation_and_rejects_changes() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let source = temp.path().join("source");
        fixture(&source)?;
        let first = temp.path().join("first");
        let second = temp.path().join("second");
        fs::create_dir(&first)?;
        fs::create_dir(&second)?;
        let runtime = provision(&first, Some(&source))?;
        let exported = temp.path().join("snapshot");
        runtime.export(&exported)?;
        assert!(runtime.export(&exported).is_err());
        fs::copy(first.join(LOCK), second.join(LOCK))?;
        assert!(Runtime::load(&second).is_err());
        fs::write(source.join("texmf-dist/fonts/new.tfm"), "new")?;
        assert!(provision(&second, Some(&source)).is_err());
        let restored = provision(&second, Some(&exported))?;
        restored.verify()?;
        fs::write(restored.root.join("texmf-dist/fonts/new.tfm"), "modified")?;
        assert!(restored.verify().is_err());
        runtime.verify()
    }

    #[cfg(unix)]
    #[test]
    fn escaping_links_abort_import_before_activation() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let source = temp.path().join("source");
        fixture(&source)?;
        std::os::unix::fs::symlink("../outside", source.join("link"))?;
        assert!(provision(temp.path(), Some(&source)).is_err());
        assert!(!temp.path().join(LOCK).exists());
        Ok(())
    }
}
