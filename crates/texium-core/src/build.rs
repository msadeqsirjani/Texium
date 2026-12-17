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

    pub fn run(&self, mode: BuildMode) -> Result<(), BuildError> {
        let _output_lock = lock_output(&self.root.join(&self.output))?;
        let status =
            latexmk::build_command(&self.root, &self.source, &self.output, self.engine, mode)
                .status()
                .map_err(BuildError::Launch)?;
        if !status.success() {
            return Err(BuildError::Failed(status));
        }
        if matches!(mode, BuildMode::Once) && !self.pdf.is_file() {
            return Err(BuildError::MissingPdf(self.pdf.clone()));
        }
        Ok(())
    }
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
