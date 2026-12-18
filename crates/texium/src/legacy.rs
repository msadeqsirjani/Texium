use std::env;
use std::ffi::{OsStr, OsString};
use std::io;
use std::path::Path;
use std::process::{Command, ExitCode};

use texium_core::{packages::Environment, Engine};

pub fn supported(name: &str) -> bool {
    Engine::ALL.iter().any(|engine| engine.executable() == name)
        || matches!(name, "latexmk" | "bibtex" | "biber" | "kpsewhich")
}

// Drop the shim directory for the child and any engines started by latexmk.
fn child_path(name: &str) -> io::Result<OsString> {
    let current = env::current_exe()?.canonicalize()?;
    let path = env::var_os("PATH").unwrap_or_default();
    let executable = format!("{name}{}", env::consts::EXE_SUFFIX);
    let directories = env::split_paths(&path)
        .filter(|dir| dir.join(&executable).canonicalize().as_ref().ok() != Some(&current));
    env::join_paths(directories).map_err(io::Error::other)
}

pub fn run(name: &str, args: &[OsString]) -> Result<ExitCode, String> {
    let mut command = Command::new(name);
    command
        .args(args)
        .env("PATH", child_path(name).map_err(|e| e.to_string())?);
    let root = env::current_dir().map_err(|e| e.to_string())?;
    // Repository discovery can itself invoke a kpsewhich shim on PATH.
    if name == "kpsewhich" && args == ["-var-value=TEXMFROOT"] {
        if let Some(runtime) =
            texium_core::runtime::Runtime::load(&root).map_err(|error| format!("{error:#}"))?
        {
            runtime
                .apply(&mut command)
                .map_err(|error| format!("{error:#}"))?;
        }
    } else {
        Environment::load_for_engine(&root, name.parse().ok())
            .map_err(|e| format!("{e:#}"))?
            .apply(&mut command)
            .map_err(|error| format!("{error:#}"))?;
    }
    let status = command
        .status()
        .map_err(|error| format!("cannot run {name}: {error}"))?;
    Ok(status
        .code()
        .and_then(|code| u8::try_from(code).ok())
        .map(ExitCode::from)
        .unwrap_or(ExitCode::FAILURE))
}

pub fn shim_name(program: &OsStr) -> Option<&str> {
    Path::new(program)
        .file_stem()?
        .to_str()
        .filter(|name| supported(name))
}
