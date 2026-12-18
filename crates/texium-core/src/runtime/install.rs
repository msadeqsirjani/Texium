use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha512};
use std::path::Path;
use std::process::Command;
use std::{env, fs, io};

const MIRROR: &str = "https://mirrors.mit.edu/CTAN/systems/texlive/tlnet";

fn run(command: &mut Command) -> Result<()> {
    let tool = command.get_program().to_string_lossy().into_owned();
    let status = command
        .status()
        .with_context(|| format!("cannot launch {tool}"))?;
    ensure!(status.success(), "{tool} failed ({status})");
    Ok(())
}

fn fetch(directory: &Path, name: &str) -> Result<()> {
    run(Command::new("curl")
        .current_dir(directory)
        .args([
            "-q",
            "-fsSL",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-time",
            "180",
            "--retry",
            "2",
            "-o",
            name,
        ])
        .arg(format!("{MIRROR}/{name}")))
}

/// Bootstrap the upstream portable distribution without system integration.
pub(super) fn bootstrap(destination: &Path) -> Result<()> {
    ensure!(
        env::var_os("TEXIUM_OFFLINE").is_none(),
        "offline mode requires texium runtime import"
    );
    let scratch = tempfile::tempdir()?;
    let directory = scratch.path();
    let archive = "install-tl-unx.tar.gz";
    let checksum = format!("{archive}.sha512");
    fetch(directory, &checksum)?;
    fetch(directory, archive)?;
    let expected = fs::read_to_string(directory.join(checksum))?;
    let mut digest = Sha512::new();
    io::copy(&mut fs::File::open(directory.join(archive))?, &mut digest)?;
    ensure!(
        expected.split_whitespace().next() == Some(format!("{:x}", digest.finalize()).as_str()),
        "TeX Live installer checksum mismatch"
    );
    run(Command::new("tar").current_dir(directory).args([
        "-xzf",
        archive,
        "--strip-components",
        "1",
    ]))?;
    let repository = format!("--repository={MIRROR}");
    run(Command::new("perl")
        .current_dir(directory)
        .args([
            "./install-tl",
            "--no-interaction",
            "--portable",
            "--scheme=scheme-basic",
            "--no-doc-install",
            "--no-src-install",
            &repository,
            "--texdir",
        ])
        .arg(destination))?;
    let bin = super::bin_directory(destination)?;
    let manager = bin.join(if cfg!(windows) { "tlmgr.bat" } else { "tlmgr" });
    let mut paths = vec![bin];
    paths.extend(env::split_paths(&env::var_os("PATH").unwrap_or_default()));
    run(Command::new(manager)
        .current_dir(directory)
        .env("PATH", env::join_paths(paths)?)
        .args([
            &repository,
            "install",
            "latexmk",
            "xetex",
            "xetexconfig",
            "fontspec",
            "xcolor",
            "mathtools",
        ]))?;
    Ok(())
}
