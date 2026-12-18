use std::fmt;
use std::io;
use std::process::{Command, ExitStatus};

use crate::{latexmk::LATEXMK, runtime::Runtime, Engine};

/// The version probe result for an executable, including tools that failed to run.
#[derive(Debug)]
pub struct ToolStatus {
    pub executable: &'static str,
    pub version: Result<Option<String>, ProbeError>,
}

#[derive(Debug)]
pub enum ProbeError {
    Launch(io::Error),
    Failed(ExitStatus),
}

impl fmt::Display for ProbeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Launch(error) => error.fmt(f),
            Self::Failed(status) => write!(f, "version probe failed ({status})"),
        }
    }
}

impl std::error::Error for ProbeError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Launch(error) => Some(error),
            Self::Failed(_) => None,
        }
    }
}

#[derive(Debug)]
pub struct Toolchain {
    pub latexmk: ToolStatus,
    pub engines: [ToolStatus; Engine::ALL.len()],
}

impl Toolchain {
    /// Probe the configured PATH without launching a document build.
    pub fn detect() -> Self {
        Self::detect_with(None)
    }

    pub fn detect_with(runtime: Option<&Runtime>) -> Self {
        Self {
            latexmk: probe(LATEXMK, "-v", runtime),
            engines: Engine::ALL.map(|engine| probe(engine.executable(), "--version", runtime)),
        }
    }

    /// At least one engine must be usable alongside the build driver.
    pub fn is_available(&self) -> bool {
        self.latexmk.version.is_ok() && self.engines.iter().any(|tool| tool.version.is_ok())
    }
}

fn probe(executable: &'static str, version_flag: &str, runtime: Option<&Runtime>) -> ToolStatus {
    let mut command = Command::new(executable);
    let version = runtime
        .map(|runtime| runtime.apply(&mut command))
        .transpose()
        .map_err(io::Error::other)
        .and_then(|_| command.arg(version_flag).output())
        .map_err(ProbeError::Launch)
        .and_then(|output| {
            if !output.status.success() {
                return Err(ProbeError::Failed(output.status));
            }
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            Ok(stdout
                .lines()
                .chain(stderr.lines())
                .map(str::trim)
                .find(|line| !line.is_empty())
                .map(str::to_owned))
        });
    ToolStatus {
        executable,
        version,
    }
}
