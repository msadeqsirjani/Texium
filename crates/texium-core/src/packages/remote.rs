use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha512};
use std::fs::{self, File};
use std::io::{self, Read, Seek};
use std::path::Path;
use std::process::Command;
use xz2::read::XzDecoder;

use super::repository::Entry;

const MAX_DOWNLOAD: u64 = 128 * 1024 * 1024;
const MAX_EXPANDED: u64 = 512 * 1024 * 1024;

fn download(url: &str) -> Result<File> {
    ensure!(
        std::env::var_os("TEXIUM_OFFLINE").is_none(),
        "network disabled by TEXIUM_OFFLINE"
    );
    let mut file = tempfile::tempfile()?;
    let status = Command::new("curl")
        .args([
            "-q",
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--globoff",
            "--proto",
            "=https",
            "--proto-redir",
            "=https",
            "--max-time",
            "120",
            "--max-filesize",
        ])
        .arg(MAX_DOWNLOAD.to_string())
        .arg("--")
        .arg(url)
        .stdout(file.try_clone()?)
        .status()
        .context("running curl for TeX Live download")?;
    ensure!(status.success(), "TeX Live download failed ({status})");
    ensure!(
        file.metadata()?.len() <= MAX_DOWNLOAD,
        "TeX Live download too large"
    );
    file.rewind()?;
    Ok(file)
}

pub(super) fn index(base: &str) -> Result<File> {
    let compressed = download(&format!("{base}/tlpkg/texlive.tlpdb.xz"))?;
    let mut file = tempfile::tempfile()?;
    let size = io::copy(
        &mut XzDecoder::new(compressed).take(MAX_EXPANDED + 1),
        &mut file,
    )?;
    ensure!(size <= MAX_EXPANDED, "TeX Live index too large");
    file.rewind()?;
    Ok(file)
}

pub(super) fn install(base: &str, name: &str, entry: &Entry, stage: &Path) -> Result<()> {
    let file = download(&format!("{base}/archive/{name}.tar.xz"))?;
    verify_archive(file, name, entry, stage)
}

fn verify_archive(mut file: File, name: &str, entry: &Entry, stage: &Path) -> Result<()> {
    let mut hash = Sha512::new();
    io::copy(&mut file, &mut hash)?;
    ensure!(
        format!("{:x}", hash.finalize()) == entry.checksum,
        "archive checksum mismatch for {name}"
    );
    file.rewind()?;
    extract(file, entry, stage)
}

fn extract(file: File, entry: &Entry, stage: &Path) -> Result<()> {
    let mut archive = tar::Archive::new(XzDecoder::new(file).take(MAX_EXPANDED));
    let mut missing = entry.files.clone();
    for member in archive.entries()? {
        let mut member = member?;
        let path = member.path()?;
        let path = path
            .to_str()
            .context("invalid archive path")?
            .trim_start_matches("./");
        let normalized = if !path.starts_with("texmf-dist/") {
            format!("texmf-dist/{path}")
        } else {
            path.to_owned()
        };
        // Only the validated index determines which files can be created.
        if !missing.remove(&normalized) {
            continue;
        }
        ensure!(
            member.header().entry_type().is_file(),
            "expected regular file {normalized}"
        );
        let target = stage.join(normalized);
        fs::create_dir_all(target.parent().context("missing archive parent")?)?;
        let mut output = File::create_new(target)?;
        let size = io::copy(&mut member, &mut output)?;
        ensure!(size == member.size(), "truncated archive member");
    }
    ensure!(
        missing.is_empty(),
        "archive missing indexed files: {missing:?}"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use xz2::write::XzEncoder;

    fn archive() -> File {
        let mut builder = tar::Builder::new(XzEncoder::new(tempfile::tempfile().unwrap(), 1));
        for path in ["tex/latex/example/demo.sty", "tex/latex/example/extra.sty"] {
            let mut header = tar::Header::new_gnu();
            header.set_size(4);
            header.set_mode(0o644);
            header.set_cksum();
            builder
                .append_data(&mut header, path, &b"demo"[..])
                .unwrap();
        }
        let mut file = builder.into_inner().unwrap().finish().unwrap();
        file.rewind().unwrap();
        file
    }

    #[test]
    fn corrupt_archive_fails_before_extraction() {
        let destination = tempfile::tempdir().unwrap();
        let mut entry = Entry {
            checksum: "0".repeat(128),
            ..Entry::default()
        };
        entry
            .files
            .insert("texmf-dist/tex/latex/example/demo.sty".into());
        let error = verify_archive(archive(), "example", &entry, destination.path()).unwrap_err();
        assert!(error.to_string().contains("archive checksum mismatch"));
        assert_eq!(fs::read_dir(destination.path()).unwrap().count(), 0);
    }

    #[test]
    fn relocated_archives_install_only_listed_inputs() {
        let destination = tempfile::tempdir().unwrap();
        let mut entry = Entry::default();
        entry
            .files
            .insert("texmf-dist/tex/latex/example/demo.sty".into());
        extract(archive(), &entry, destination.path()).unwrap();
        let directory = destination.path().join("texmf-dist/tex/latex/example");
        assert_eq!(fs::read(directory.join("demo.sty")).unwrap(), b"demo");
        assert!(!directory.join("extra.sty").exists());
        entry.files.clear();
        entry
            .files
            .insert("texmf-dist/tex/latex/example/missing.sty".into());
        assert!(extract(archive(), &entry, destination.path()).is_err());
    }
}
