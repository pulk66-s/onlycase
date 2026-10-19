//! HTTP routes of the mail service: the email log of the admin panel and the development "latest link" helper.

use axum::extract::{RawQuery, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use platform::auth::require_super_admin;
use platform::{AppState, Result};
use serde_json::json;

use crate::email_log::{list_email_log, EmailLogFilter, EmailStatus};
use crate::{dev_link_for, dev_links_enabled};

pub fn router() -> Router<AppState> {
    Router::new().route("/api/admin/emails", get(admin_emails)).route("/api/auth/dev-mail", get(dev_mail))
}

/// `searchParams.get(name)`: the first value of the parameter (empty string included).
fn param(query: &Option<String>, name: &str) -> Option<String> {
    url::form_urlencoded::parse(query.as_deref().unwrap_or("").as_bytes()).find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
}

/// Who received which email (`?q=` address or username, `?status=SENT|FAILED`, `?before=` ISO date for the next page).
/// Super admin only.
async fn admin_emails(State(p): State<AppState>, headers: HeaderMap, RawQuery(query): RawQuery) -> Result<Response> {
    require_super_admin(&p, &headers).await?;
    let status = match param(&query, "status").as_deref() {
        Some("SENT") => Some(EmailStatus::Sent),
        Some("FAILED") => Some(EmailStatus::Failed),
        _ => None,
    };
    let page = list_email_log(&p, EmailLogFilter { q: param(&query, "q"), status, before: param(&query, "before") }).await?;
    Ok(Json(page).into_response())
}

/// Development only: the latest link emailed to `?email=`. A bare 404 when the dev links are off (and in production).
async fn dev_mail(State(p): State<AppState>, RawQuery(query): RawQuery) -> Response {
    if !dev_links_enabled(&p) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let email = param(&query, "email").unwrap_or_default();
    Json(json!({ "link": dev_link_for(&email) })).into_response()
}
