//! Files from the web editor build, embedded at compile time.
use axum::{
    http::{header, StatusCode},
    response::{Html, IntoResponse, Response},
};

include!(concat!(env!("OUT_DIR"), "/assets.rs"));

fn embedded(name: &str) -> Option<(&'static str, &'static [u8])> {
    ASSETS
        .iter()
        .find(|(file, _, _)| *file == name)
        .map(|(_, mime, data)| (*mime, *data))
}

pub(super) async fn asset(axum::extract::Path(name): axum::extract::Path<String>) -> Response {
    match embedded(&name).filter(|_| name != "index.html") {
        Some((mime, data)) => ([(header::CONTENT_TYPE, mime)], data).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// The editor page, with the saved theme applied before scripts run.
pub(super) async fn index() -> Html<String> {
    let theme = super::read_source(".texium/theme").unwrap_or_default();
    let mode = match theme.as_str() {
        "light" => "light",
        "dark" => "dark",
        _ => "system",
    };
    page(mode, false)
}

/// The page that loads every screen, with a light, dark or system theme. Scripts
/// look at data-mode to tell a server with accounts from a local session.
pub(super) fn page(theme: &str, server: bool) -> Html<String> {
    let mode = if server { "server" } else { "local" };
    let page = embedded("index.html").map_or("", |(_, data)| {
        std::str::from_utf8(data).unwrap_or_default()
    });
    Html(page.replace(
        r#"data-theme="system""#,
        &format!(r#"data-theme="{theme}" data-mode="{mode}""#),
    ))
}
