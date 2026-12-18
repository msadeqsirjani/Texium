use sha2::{Digest, Sha256};
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitStatus;

use crate::{latexmk, Engine};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BuildMode {
    Once,
    Watch,
}

#[derive(Debug)]
pub enum BuildError {
    InvalidSource(PathBuf),
    ReadSource { path: PathBuf, source: io::Error },
    CreateOutput { path: PathBuf, source: io::Error },
    LockOutput { path: PathBuf, source: io::Error },
    Packages(anyhow::Error),
    Launch(io::Error),
    Failed(ExitStatus),
    MissingPdf(PathBuf),
}

impl fmt::Display for BuildError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSource(path) => {
                write!(f, "expected a regular .tex file at {}", path.display())
            }
            Self::ReadSource { path, source } => {
                write!(
                    f,
                    "could not access LaTeX source {}: {source}",
                    path.display()
                )
            }
            Self::CreateOutput { path, source } => {
                write!(f, "could not create {}: {source}", path.display())
            }
            Self::LockOutput { path, source } if source.kind() == io::ErrorKind::WouldBlock => {
                write!(f, "another Texium build is using {}", path.display())
            }
            Self::LockOutput { path, source } => {
                write!(f, "could not lock {}: {source}", path.display())
            }
            Self::Packages(error) => write!(f, "package environment: {error:#}"),
            Self::Launch(source) if source.kind() == io::ErrorKind::NotFound => {
                write!(f, "latexmk was not found on PATH")
            }
            Self::Launch(source) => write!(f, "could not run latexmk: {source}"),
            Self::Failed(status) => {
                write!(f, "latexmk failed ({status})")
            }
            Self::MissingPdf(path) => write!(f, "latexmk did not produce {}", path.display()),
        }
    }
}

impl std::error::Error for BuildError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::ReadSource { source, .. }
            | Self::CreateOutput { source, .. }
            | Self::LockOutput { source, .. }
            | Self::Launch(source) => Some(source),
            Self::Packages(error) => Some(error.as_ref()),
            _ => None,
        }
    }
}

/// Paths and engine for one local document build.
pub struct Build {
    root: PathBuf,
    source: PathBuf,
    output: PathBuf,
    pdf: PathBuf,
    engine: Engine,
}

impl Build {
    pub fn new(source: &Path, engine: Engine) -> Result<Self, BuildError> {
        Self::from_project(source, Some(engine))
    }

    /// Select the explicit engine first, then the entry point's manifest default.
    pub fn from_project(source: &Path, engine: Option<Engine>) -> Result<Self, BuildError> {
        // Resolve the working directory without changing the entry point's name.
        let name = source
            .file_name()
            .ok_or_else(|| BuildError::InvalidSource(source.into()))?;
        let parent = source
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        if source
            .extension()
            .is_none_or(|extension| !extension.eq_ignore_ascii_case("tex"))
        {
            return Err(BuildError::InvalidSource(source.into()));
        }

        let read_error = |error| BuildError::ReadSource {
            path: source.into(),
            source: error,
        };
        let root = parent.canonicalize().map_err(read_error)?;
        if !root.join(name).metadata().map_err(read_error)?.is_file() {
            return Err(BuildError::InvalidSource(source.into()));
        }

        let engine = match engine {
            Some(engine) => engine,
            None => crate::packages::project_engine(&root).map_err(BuildError::Packages)?,
        };
        let output = Path::new(".texium").join("build").join(engine.executable());
        let pdf = root.join(&output).join(name).with_extension("pdf");
        Ok(Self {
            root,
            // A relative path with a directory component avoids leading option characters.
            source: Path::new(".").join(name),
            output,
            pdf,
            engine,
        })
    }

    pub fn pdf(&self) -> &Path {
        &self.pdf
    }

    /// Require an existing matching package lock and disable automatic additions.
    pub fn run_locked(&self, mode: BuildMode) -> Result<(), BuildError> {
        let _output_lock = lock_output(&self.root.join(&self.output))?;
        self.run_once(mode, true)
    }

    pub fn run(&self, mode: BuildMode) -> Result<(), BuildError> {
        let _output_lock = lock_output(&self.root.join(&self.output))?;
        if mode != BuildMode::Once
            || !crate::packages::prepare_build(&self.root).map_err(BuildError::Packages)?
        {
            return self.run_once(mode, false);
        }
        let log = self.pdf.with_extension("log");
        let mut attempted = std::collections::BTreeSet::new();
        let modified = || fs::metadata(&log).and_then(|m| m.modified()).ok();
        loop {
            let before = modified();
            let result = self.run_once(mode, false);
            if !matches!(result, Err(BuildError::Failed(_)))
                || attempted.len() >= 16
                || modified() == before
            {
                return result;
            }
            let Some(file) = missing_input(&log) else {
                return result;
            };
            if !attempted.insert(file.clone()) {
                return result;
            }
            crate::packages::install_missing(&self.root, &file, self.engine)
                .map_err(BuildError::Packages)?;
        }
    }

    fn run_once(&self, mode: BuildMode, require_lock: bool) -> Result<(), BuildError> {
        let environment = crate::packages::Environment::load_for_build(
            &self.root,
            Some(self.engine),
            require_lock,
        )
        .map_err(BuildError::Packages)?;
        // latexmk tracks the old files, but cannot see a change in search order.
        let marker = self.pdf.with_extension("texium-inputs");
        let fingerprint = if environment.runtime.is_some() || environment.inputs.is_some() {
            let mut hash = Sha256::new();
            if let Some(runtime) = &environment.runtime {
                hash.update(runtime.root.as_os_str().as_encoded_bytes());
                hash.update([0]);
            }
            if let Some(inputs) = &environment.inputs {
                hash.update(inputs.as_encoded_bytes());
            }
            for (variable, paths) in &environment.resources {
                hash.update([0]);
                hash.update(variable);
                hash.update([0]);
                hash.update(paths.as_encoded_bytes());
            }
            for checksum in &environment.native_checksums {
                hash.update([0]);
                hash.update(checksum);
            }
            Some(hash.finalize())
        } else {
            None
        };
        let previous = fs::read(&marker).ok();
        let force = previous.as_deref() != fingerprint.as_ref().map(|hash| &hash[..]);
        let mut command = latexmk::build_command(
            &self.root,
            &self.source,
            &self.output,
            self.engine,
            mode,
            force,
        );
        environment
            .apply(&mut command)
            .map_err(BuildError::Packages)?;
        if force {
            fs::write(&marker, []).map_err(|source| BuildError::CreateOutput {
                path: marker.clone(),
                source,
            })?;
        }
        let status = command.status().map_err(BuildError::Launch)?;
        if !status.success() {
            return Err(BuildError::Failed(status));
        }
        if matches!(mode, BuildMode::Once) && !self.pdf.is_file() {
            return Err(BuildError::MissingPdf(self.pdf.clone()));
        }
        if force && mode == BuildMode::Once {
            let saved = match fingerprint {
                Some(hash) => fs::write(&marker, hash),
                None => fs::remove_file(&marker),
            };
            saved.map_err(|source| BuildError::CreateOutput {
                path: marker,
                source,
            })?;
        }
        Ok(())
    }
}

fn missing_input(log: &Path) -> Option<String> {
    let bytes = fs::read(log).ok()?;
    String::from_utf8_lossy(&bytes).lines().find_map(|line| {
        let (_, rest) = line.split_once("LaTeX Error: File `")?;
        let file = rest.strip_suffix("' not found.")?;
        let (stem, extension) = file.rsplit_once('.')?;
        (matches!(extension, "sty" | "cls")
            && !stem.is_empty()
            && stem
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b)))
        .then(|| file.to_owned())
    })
}

fn lock_output(output: &Path) -> Result<fs::File, BuildError> {
    fs::create_dir_all(output).map_err(|source| BuildError::CreateOutput {
        path: output.to_path_buf(),
        source,
    })?;

    let lock_error = |source| BuildError::LockOutput {
        path: output.to_path_buf(),
        source,
    };
    let lock = fs::File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(output.join(".texium.lock"))
        .map_err(lock_error)?;
    lock.try_lock().map_err(|error| lock_error(error.into()))?;
    Ok(lock)
}
