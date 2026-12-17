use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const STARTER: &str =
    "\\documentclass{article}\n\\begin{document}\nHello, Texium!\n\\end{document}\n";
pub const DEFAULT_SOURCE: &str = "main.tex";

/// Creates a starter document and preserves any existing main.tex.
pub fn init(directory: &Path) -> io::Result<PathBuf> {
    fs::create_dir_all(directory)?;
    let source = directory.join(DEFAULT_SOURCE);
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&source)?;
    if let Err(error) = file.write_all(STARTER.as_bytes()) {
        drop(file);
        let _ = fs::remove_file(&source);
        return Err(error);
    }
    Ok(source)
}
