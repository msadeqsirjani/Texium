mod args;
mod legacy;
mod web;

use std::env;
use std::ffi::OsString;
use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use texium_core::packages::{resolve, Resolution};

use texium_core::{init, Build, BuildError, BuildMode, Toolchain};

use crate::args::{CliCommand, RuntimeAction, HELP};
use texium_core::runtime::{self, Runtime};

fn main() -> ExitCode {
    let mut arguments = env::args_os();
    let program = arguments.next().unwrap_or_default();
    let args: Vec<OsString> = arguments.collect();
    if let Some(name) = legacy::shim_name(&program) {
        return legacy::run(name, &args).unwrap_or_else(fail);
    }
    if let Some(name) = args
        .first()
        .and_then(|arg| arg.to_str())
        .filter(|name| legacy::supported(name))
    {
        return legacy::run(name, &args[1..]).unwrap_or_else(fail);
    }
    let command = match CliCommand::parse(&args) {
        Ok(command) => command,
        Err(error) => return fail(error),
    };
    match run(command) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => fail(error),
    }
}

fn fail(error: impl fmt::Display) -> ExitCode {
    eprintln!("texium: {error}");
    ExitCode::FAILURE
}

#[derive(Debug)]
enum RunError {
    Init {
        directory: PathBuf,
        source: io::Error,
    },
    Build(BuildError),
    Packages(String),
    ToolchainUnavailable,
}

impl fmt::Display for RunError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Init { directory, source } => {
                write!(f, "could not initialize {}: {source}", directory.display())
            }
            Self::Build(error @ BuildError::Launch(source))
                if source.kind() == io::ErrorKind::NotFound =>
            {
                write!(f, "{error}; run texium doctor")
            }
            Self::Build(error @ BuildError::Failed(_)) => {
                write!(f, "{error}; see the build output above")
            }
            Self::Build(error) => error.fmt(f),
            Self::Packages(message) => f.write_str(message),
            Self::ToolchainUnavailable => f.write_str(
                "install latexmk and at least one LaTeX engine, then make them available on PATH",
            ),
        }
    }
}

impl From<BuildError> for RunError {
    fn from(error: BuildError) -> Self {
        Self::Build(error)
    }
}

fn run(command: CliCommand) -> Result<(), RunError> {
    match command {
        CliCommand::Help => println!("{HELP}"),
        CliCommand::Version => println!("texium {}", env!("CARGO_PKG_VERSION")),
        CliCommand::Init { directory } => {
            let source = init(&directory).map_err(|source| RunError::Init { directory, source })?;
            println!("Created {}", source.display());
        }
        CliCommand::Compile {
            source,
            engine,
            locked,
            mode,
        } => {
            let build = Build::from_project(&source, engine)?;
            if mode == BuildMode::Watch {
                println!(
                    "Watching {}. PDF will be written to {}",
                    source.display(),
                    build.pdf().display()
                );
            }
            if locked {
                build.run_locked(mode)?;
            } else {
                build.run(mode)?;
            }
            if mode == BuildMode::Once {
                println!("Built {}", build.pdf().display());
            }
        }
        CliCommand::Add(_) | CliCommand::Update | CliCommand::Tree | CliCommand::Sync => {
            let root = Path::new(".");
            let resolution = match &command {
                CliCommand::Add(name) => resolve(root, Some(name)),
                CliCommand::Update => resolve(root, None),
                _ => Resolution::load(root),
            }
            .map_err(|error| RunError::Packages(format!("{error:#}")))?;
            if command == CliCommand::Sync {
                resolution
                    .sync(root)
                    .map_err(|error| RunError::Packages(format!("{error:#}")))?;
            }
            println!("{}", resolution.tree());
        }
        CliCommand::Export(destination) => {
            let executable =
                env::current_exe().map_err(|error| RunError::Packages(error.to_string()))?;
            runtime::export_environment(Path::new("."), &destination, &executable)
                .map_err(|error| RunError::Packages(format!("{error:#}")))?;
            println!("Exported build environment to {}", destination.display());
        }
        CliCommand::Runtime(action) => {
            let root = Path::new(".");
            let result = match action {
                RuntimeAction::MigrateTexLive => runtime::migrate_texlive(root).map(|rt| rt.root),
                RuntimeAction::Rollback => runtime::rollback(root).map(|rt| rt.root),
                RuntimeAction::Upgrade(source) => {
                    runtime::upgrade(root, source.as_deref()).map(|rt| rt.root)
                }
                RuntimeAction::Install => runtime::provision(root, None).map(|rt| rt.root),
                RuntimeAction::Import(path) => {
                    runtime::provision(root, Some(&path)).map(|rt| rt.root)
                }
                RuntimeAction::Verify | RuntimeAction::Export(_) => {
                    let selected = Runtime::load(root)
                        .map_err(|error| RunError::Packages(format!("{error:#}")))?
                        .ok_or_else(|| {
                            RunError::Packages("run texium runtime install first".into())
                        })?;
                    if let RuntimeAction::Export(path) = action {
                        selected.export(&path).map(|_| path)
                    } else {
                        selected.verify().map(|_| selected.root)
                    }
                }
            }
            .map_err(|error| RunError::Packages(format!("{error:#}")))?;
            println!("Runtime ready at {}", result.display());
        }
        CliCommand::Serve => web::serve().map_err(|err| RunError::Packages(err.to_string()))?,
        CliCommand::Server(command) => {
            web::server::run(command).map_err(|error| RunError::Packages(error.to_string()))?;
        }
        CliCommand::Doctor => {
            let runtime = Runtime::load(Path::new("."))
                .map_err(|error| RunError::Packages(format!("{error:#}")))?;
            if let Some(selected) = &runtime {
                println!("Runtime: {}", selected.root.display());
            }
            let tools = Toolchain::detect_with(runtime.as_ref());
            for tool in std::iter::once(&tools.latexmk).chain(&tools.engines) {
                match &tool.version {
                    Ok(version) => println!(
                        "{}: {}",
                        tool.executable,
                        version.as_deref().unwrap_or("available")
                    ),
                    Err(error) => println!("{}: {error}", tool.executable),
                }
            }
            if !tools.is_available() {
                return Err(RunError::ToolchainUnavailable);
            }
        }
    }
    Ok(())
}
