//! Workspace display name, tags and theme shared by all projects.
use super::super::{error, read_source, Failure};
use super::*;
use std::{fs, io::Write, path::Path};

pub(in crate::web) async fn settings() -> Result<String, Failure> {
    let file = Path::new(".texium/library.json");
    if !file.exists() {
        return Ok("{}".into());
    }
    read_source(file).map_err(error)
}

pub(in crate::web) async fn save_settings(body: String) -> Result<(), Failure> {
    check_settings(&body)?;
    save_workspace("library.json", &body)
}

/// Validate a display name and the list of tags with their colours.
pub(in crate::web) fn check_settings(body: &str) -> Result<serde_json::Value, Failure> {
    let data: serde_json::Value = serde_json::from_str(body).map_err(bad)?;
    let tags = data["tags"]
        .as_array()
        .ok_or_else(|| bad("Invalid tags."))?;
    if body.len() > 65536
        || tags.len() > 256
        || tags.iter().any(|t| {
            t["name"]
                .as_str()
                .is_none_or(|n| n.trim().is_empty() || n.chars().count() > 40)
                || t["color"].as_str().is_none_or(|c| {
                    c.len() != 7
                        || !c.starts_with('#')
                        || !c[1..].bytes().all(|b| b.is_ascii_hexdigit())
                })
        })
        || data["name"].as_str().is_none_or(|n| n.chars().count() > 80)
    {
        return Err(bad("Invalid workspace name or tag list."));
    }
    Ok(data)
}

pub(in crate::web) fn is_theme(name: &str) -> bool {
    matches!(name, "light" | "dark" | "system")
}

pub(in crate::web) async fn save_theme(body: String) -> Result<(), Failure> {
    if !is_theme(&body) {
        return Err(bad("Invalid theme."));
    }
    save_workspace("theme", &body)
}

pub(super) fn save_workspace(name: &str, body: &str) -> Result<(), Failure> {
    let dir = Path::new(".texium");
    if !real_dir(dir) {
        fs::create_dir(dir).map_err(error)?;
    }
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(error)?;
    file.write_all(body.as_bytes()).map_err(error)?;
    file.persist(dir.join(name)).map_err(error)?;
    Ok(())
}
