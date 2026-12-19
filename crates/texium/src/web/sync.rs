//! Map the current PDF to indexed sources only. Coordinates are PDF points
//! measured from the top left, independent of browser zoom and pixel density.
use super::{error, selected, Failure, Session};
use axum::{
    extract::Path,
    http::{HeaderMap, StatusCode},
    Extension,
};
use serde_json::json;
use std::{process::Command, sync::Arc};

enum Query {
    View(String, u32),
    Edit(u32, f64, f64),
}

pub(super) async fn view(
    Extension(session): Extension<Arc<Session>>,
    Path((id, line)): Path<(u64, u32)>,
    headers: HeaderMap,
) -> Result<String, Failure> {
    let file = selected(&session, &headers)?;
    if line == 0 || line > i32::MAX as u32 {
        return Err((StatusCode::BAD_REQUEST, "Invalid source line.".into()));
    }
    lookup(session, id, Query::View(file, line)).await
}

pub(super) async fn edit(
    Extension(session): Extension<Arc<Session>>,
    Path((id, page, x, y)): Path<(u64, u32, f64, f64)>,
) -> Result<String, Failure> {
    if page == 0
        || page > i32::MAX as u32
        || ![x, y].iter().all(|v| (0.0..=1_000_000.0).contains(v))
    {
        return Err((StatusCode::BAD_REQUEST, "Invalid PDF position.".into()));
    }
    lookup(session, id, Query::Edit(page, x, y)).await
}

async fn lookup(session: Arc<Session>, id: u64, query: Query) -> Result<String, Failure> {
    tokio::task::spawn_blocking(move || {
        let _guard = session.writer.try_lock().map_err(|_| {
            (
                StatusCode::CONFLICT,
                "Wait for the save or build to finish.".into(),
            )
        })?;
        let preview = session.preview.lock().map_err(error)?;
        let (_, pdf) = preview
            .as_ref()
            .filter(|(current, _)| *current == id)
            .ok_or((
                StatusCode::CONFLICT,
                "Compile again to update source locations.".to_owned(),
            ))?;
        let mut cmd = Command::new("synctex");
        match &query {
            Query::View(file, line) => {
                let source = session.root.canonicalize().map_err(error)?.join(file);
                cmd.args(["view", "-i"])
                    .arg(format!("{line}:0:{}", source.display()))
                    .arg("-o")
                    .arg(pdf);
            }
            Query::Edit(page, x, y) => {
                cmd.args(["edit", "-o"])
                    .arg(format!("{page}:{x}:{y}:{}", pdf.display()));
            }
        }
        let output = cmd.env("LC_ALL", "C").output().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Install the synctex command from TeX Live and restart Texium.".into(),
                )
            } else {
                error(e)
            }
        })?;
        let text = String::from_utf8_lossy(&output.stdout);
        let field = |name: &str| text.lines().find_map(|line| line.strip_prefix(name));
        let number = |name: &str| field(name)?.parse::<f64>().ok().filter(|v| v.is_finite());
        let positive = |name: &str| field(name)?.parse::<u32>().ok().filter(|v| *v > 0);
        let missing = || {
            (
                StatusCode::NOT_FOUND,
                "No matching project location. Try nearby text.".to_owned(),
            )
        };
        if !output.status.success() {
            return Err(missing());
        }
        match query {
            Query::View(..) => Ok(json!({
                "page":positive("Page:").ok_or_else(missing)?,
                "x":number("x:").ok_or_else(missing)?,
                "y":number("y:").ok_or_else(missing)?,
            })
            .to_string()),
            Query::Edit(..) => {
                let input = std::fs::canonicalize(field("Input:").ok_or_else(missing)?)
                    .map_err(|_| missing())?;
                let index = session
                    .tree
                    .lock()
                    .map_err(error)?
                    .files
                    .iter()
                    .position(|file| {
                        std::fs::canonicalize(session.root.join(file)).is_ok_and(|p| p == input)
                    })
                    .ok_or_else(missing)?;
                Ok(
                    json!({"index":index,"line":positive("Line:").ok_or_else(missing)?})
                        .to_string(),
                )
            }
        }
    })
    .await
    .map_err(error)?
}
