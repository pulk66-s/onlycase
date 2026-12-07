//! Connection log (`src/server/connection-log.ts`, LCEN art. 6-II, décret 2021-1362): every sign-in attempt, successful or
//! not, with the address it came from, kept 1 year and then purged by the retention job. Never a password, a token or the
//! address typed in: just the account it matched, if any. Attempts turned away before any credential is checked
//! (rate-limited, malformed body, Google sign-in cancelled or with a bad state) are not logged.
//!
//! API bearer tokens (`method = "token"`) are only on the Node side: `/api/mcp` is not ported yet.

use axum::http::HeaderMap;

use crate::db::new_id;
use crate::error::{Error, ErrorCode};
use crate::ratelimit::client_ip;
use crate::text::{js_slice, js_trim};
use crate::Platform;

/// Browser or client, cut at this many characters (`MAX_USER_AGENT`).
pub const MAX_USER_AGENT: usize = 300;

/// The request's address and browser (`clientOf`).
#[derive(Debug, Clone, PartialEq)]
pub struct Client {
    pub ip: String,
    pub user_agent: Option<String>,
}

pub fn client_of(headers: &HeaderMap) -> Client {
    Client { ip: client_ip(headers), user_agent: headers.get("user-agent").and_then(|v| v.to_str().ok()).map(str::to_string) }
}

/// `failureReason`: the error code of a failed attempt (the message is not kept).
pub fn failure_reason(e: &Error) -> &'static str {
    e.code().map(ErrorCode::as_str).unwrap_or("ERROR")
}

/// `recordConnection`: one attempt, and its row id (`None` when it could not be written). Never fails: a broken log must
/// not stop a sign-in.
pub async fn record(p: &Platform, client: &Client, method: &str, success: bool, user_id: Option<&str>, reason: Option<&str>) -> Option<String> {
    let user_agent = client.user_agent.as_deref().map(|ua| js_slice(ua, MAX_USER_AGENT)).filter(|ua| !ua.is_empty());
    let reason = if success { None } else { Some(js_slice(reason.unwrap_or("ERROR"), 60)) };
    let id = new_id();
    let result = sqlx::query(
        r#"INSERT INTO "ConnectionLog" ("id", "createdAt", "userId", "ip", "userAgent", "method", "success", "reason")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"#,
    )
    .bind(&id)
    .bind(p.now())
    .bind(user_id)
    .bind(js_slice(&client.ip, 100))
    .bind(user_agent)
    .bind(method)
    .bind(success)
    .bind(reason)
    .execute(&p.pool)
    .await;
    match result {
        Ok(_) => Some(id),
        Err(e) => {
            eprintln!("[connection log] {e}");
            None
        }
    }
}

/// `recordPasswordFailure`: a refused password sign-in, with the account whose address was typed in (if any). A rate-limited
/// attempt is not logged.
pub async fn record_password_failure(p: &Platform, client: &Client, email: &str, e: &Error) {
    if e.code() == Some(ErrorCode::RATE_LIMITED) {
        return;
    }
    let user_id: Option<String> =
        sqlx::query_scalar(r#"SELECT "id" FROM "User" WHERE "email" = $1"#).bind(js_trim(email).to_lowercase()).fetch_optional(&p.pool).await.ok().flatten();
    record(p, client, "password", false, user_id.as_deref(), Some(failure_reason(e))).await;
}
