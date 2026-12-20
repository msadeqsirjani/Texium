//! Embed the web editor build from `src/web/dist` as a fixed allowlist of files.
use std::{env, fs, path::Path};

fn main() {
    let dist = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("src/web/dist");
    println!("cargo:rerun-if-changed={}", dist.display());
    let mut entries = Vec::new();
    for entry in fs::read_dir(&dist).expect("run `npm run build` in web/ to create src/web/dist") {
        let path = entry.unwrap().path();
        println!("cargo:rerun-if-changed={}", path.display());
        let name = path.file_name().unwrap().to_str().unwrap().to_owned();
        if !path.is_file() || name.starts_with('.') {
            continue;
        }
        let mime = match path.extension().and_then(|e| e.to_str()) {
            Some("js" | "mjs") => "text/javascript",
            Some("css") => "text/css",
            Some("html") => "text/html; charset=utf-8",
            Some("woff2") => "font/woff2",
            Some("svg") => "image/svg+xml",
            Some("txt") => "text/plain; charset=utf-8",
            _ => panic!("unexpected web asset type: {name}"),
        };
        entries.push(format!(
            "    ({name:?}, {mime:?}, include_bytes!({:?})),",
            path.display().to_string()
        ));
    }
    entries.sort();
    let code = format!(
        "/// Files from the web editor build, served by name.\npub(super) static ASSETS: &[(&str, &str, &[u8])] = &[\n{}\n];\n",
        entries.join("\n")
    );
    fs::write(
        Path::new(&env::var("OUT_DIR").unwrap()).join("assets.rs"),
        code,
    )
    .unwrap();
}
