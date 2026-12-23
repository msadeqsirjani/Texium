//! Create projects from templates or uploaded archives.
use super::super::{error, files, Failure, DEFAULT_SOURCE};
use super::*;
use axum::{
    body::Bytes,
    extract::{Path as Route, State},
    http::StatusCode,
};
use std::{
    fs,
    io::{self},
    path::Path,
    sync::Arc,
};

pub(in crate::web) async fn create(
    State(library): State<Arc<Library>>,
    Route((template, name)): Route<(String, String)>,
    body: Bytes,
) -> Result<String, Failure> {
    tokio::task::spawn_blocking(move || create_project(&library, &template, &name, &body))
        .await
        .map_err(error)?
}

pub(super) fn create_project(
    library: &Library,
    template: &str,
    name: &str,
    body: &[u8],
) -> Result<String, Failure> {
    files::validate_name(name)?;
    if name.contains('/') || name.len() > 160 {
        return Err(bad("Use a single folder name up to 160 bytes."));
    }
    let base = Path::new(FOLDER);
    if !real_dir(base) {
        fs::create_dir(base).map_err(error)?;
    }
    let target = base.join(name);
    let vacant = || match fs::symlink_metadata(&target) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        _ => Err((
            StatusCode::CONFLICT,
            "That project name is already in use.".to_string(),
        )),
    };
    vacant()?;
    let stage = tempfile::tempdir_in(base).map_err(error)?;
    let root = stage.path();
    if template == "git" {
        // Only the local library uses this method. The multi-user server
        // calls fill directly and cannot inherit host Git credentials.
        super::super::git::clone_project(root, body)?;
    } else {
        fill(root, template, body)?;
    }
    vacant()?;
    fs::rename(root, &target).map_err(error)?;
    let id = library.register(target).map_err(error)?;
    Ok(serde_json::json!({"id":id}).to_string())
}

/// Write the first files of a project into an empty folder.
pub(in crate::web) fn fill(root: &Path, template: &str, body: &[u8]) -> Result<(), Failure> {
    match template {
        "blank" => {
            texium_core::init(root).map_err(error)?;
        }
        "article" => {
            fs::write(
                root.join(DEFAULT_SOURCE),
                r"\documentclass{article}
\title{Research notes}
\author{Your name}
\begin{document}
\maketitle
\begin{abstract}
Summarize the question and your main finding.
\end{abstract}
\input{sections/introduction}
\section{Results}
Describe your findings here.
\end{document}
",
            )
            .map_err(error)?;
            fs::create_dir(root.join("sections")).map_err(error)?;
            fs::write(
                root.join("sections/introduction.tex"),
                r"\section{Introduction}
Introduce your research question here.
",
            )
            .map_err(error)?;
        }
        "report" => fs::write(
            root.join(DEFAULT_SOURCE),
            r"\documentclass{report}
\title{Project report}
\author{Your name}
\begin{document}
\maketitle
\tableofcontents
\chapter{Overview}
Describe the goals of the project.
\chapter{Methods}
Describe the approach.
\chapter{Conclusions}
Summarize the results.
\end{document}
",
        )
        .map_err(error)?,
        "import" => {
            fs::create_dir(root.join(".texium")).map_err(error)?;
            super::archive::unpack(root, body)?;
            fs::write(root.join(".texium/editor.json"), r#"{"onOpen":false}"#).map_err(error)?;
        }
        _ => return Err(bad("Unknown template.")),
    }
    Ok(())
}
