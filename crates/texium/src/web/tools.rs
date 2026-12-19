//! Local document tools used by the editor's File menu.
use super::{error, Failure, Session};
use axum::{
    extract::Path,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Extension,
};
use std::{
    io::{Seek, Write},
    process::Command,
    sync::Arc,
};

pub(super) async fn document(
    Extension(session): Extension<Arc<Session>>,
    Path(format): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    tokio::task::spawn_blocking(move || run_document_tool(&session, &format, &headers))
        .await
        .map_err(error)?
}

fn run_document_tool(
    session: &Session,
    format: &str,
    headers: &HeaderMap,
) -> Result<Response, Failure> {
    let _writer = session.writer.try_lock().map_err(|_| {
        (
            StatusCode::CONFLICT,
            "Wait for the current operation to finish.".to_owned(),
        )
    })?;
    session.tree.lock().map_err(error)?.check(headers)?;
    let main = super::compile::compile_settings(session)?.main;
    let source = super::read_source(session.root.join(&main)).map_err(error)?;
    let (program, mime) = match format {
        "count" => ("texcount", "text/plain"),
        "docx" => (
            "pandoc",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ),
        "markdown" => ("pandoc", "text/markdown"),
        "html" => ("pandoc", "text/html"),
        _ => return Err((StatusCode::BAD_REQUEST, "Unknown document format.".into())),
    };
    let mut command = Command::new(program);
    let mut warnings = false;
    command.current_dir(&session.root);
    if format == "count" {
        command.args([
            "-inc",
            "-total",
            "-template={word}|{headerword}|{otherword}|{header}|{float}|{imath}|{dmath}",
        ]);
        command.arg(&main);
    } else {
        command.args(["--sandbox", "--from=latex", "--to", format]);
        if format == "html" {
            let title =
                super::projects::display_name(&session.root).unwrap_or_else(|| "Texium".into());
            command.args(["--standalone", "--metadata", &format!("pagetitle={title}")]);
        }
        // Pandoc's sandbox cannot resolve included source files itself.
        if source.contains("\\input") || source.contains("\\include{") {
            let expanded = Command::new("latexpand")
                .current_dir(&session.root)
                .arg(&main)
                .output()
                .map_err(|e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("Multi-file conversion requires latexpand. {e}"),
                    )
                })?;
            if !expanded.status.success()
                || expanded.stdout.is_empty()
                || expanded.stdout.len() > super::projects::MAX_ARCHIVE
            {
                return Err((
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "Could not expand included LaTeX files. Check the file paths and project size."
                        .into(),
                ));
            }
            warnings = !expanded.stderr.is_empty();
            let mut input = tempfile::tempfile().map_err(error)?;
            input.write_all(&expanded.stdout).map_err(error)?;
            input.rewind().map_err(error)?;
            command.stdin(input);
        } else {
            command.arg(&main);
        }
    }
    let output = command.output().map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Could not run {program}. Check your installation. {e}"),
        )
    })?;
    if !output.status.success() || output.stdout.is_empty() {
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            format!(
                "{program} failed. {}",
                String::from_utf8_lossy(&output.stderr)
            ),
        ));
    }
    let mut response = ([(header::CONTENT_TYPE, mime)], output.stdout).into_response();
    if warnings || !output.stderr.is_empty() {
        response
            .headers_mut()
            .insert("x-texium-warning", "true".parse().unwrap());
    }
    Ok(response)
}
