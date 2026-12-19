//! Restrict the local server to its own origin and session key.
use super::projects;
use axum::{
    extract::{Request, State},
    http::{header, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};
use std::sync::Arc;

pub(super) struct Auth {
    pub host: String,
    pub authorization: String,
    pub library: Arc<projects::Library>,
}

pub(super) async fn guard(
    State(session): State<Arc<Auth>>,
    mut req: Request,
    next: Next,
) -> Response {
    let headers = req.headers();
    if headers
        .get(header::HOST)
        .is_none_or(|h| h != session.host.as_str())
        || headers
            .get(header::ORIGIN)
            .is_some_and(|o| o != format!("http://{}", session.host).as_str())
        || (req.uri().path().starts_with("/api/")
            && headers
                .get(header::AUTHORIZATION)
                .is_none_or(|h| h != session.authorization.as_str()))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let path = req.uri().path();
    let image_worker = path == "/image-import.js";
    if path.starts_with("/api/") && path != "/api/projects" && !path.starts_with("/api/projects/") {
        let id = match headers.get("x-texium-project") {
            None => "root",
            Some(value) => value.to_str().unwrap_or(""),
        };
        match session.library.open(id, path == "/api/project") {
            Ok(project) => {
                req.extensions_mut().insert(project);
            }
            Err(failure) => return failure.into_response(),
        }
    }
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(header::CONTENT_SECURITY_POLICY, "default-src 'none'; script-src 'self'; worker-src 'self'; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src blob:; frame-ancestors 'none'; base-uri 'none'".parse().unwrap());
    if image_worker {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; connect-src https:".parse().unwrap(),
        );
    }
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    res
}
