//! Small helpers shared by the engagement modules.

use platform::{Error, ErrorCode, Result};
use sqlx::PgConnection;

/// `caseAvailable`: the drop is on sale (case active, collection LIVE, its creator active).
pub(crate) fn case_available(active: bool, series_status: &str, creator_active: bool) -> bool {
    active && series_status == "LIVE" && creator_active
}

/// `coverUrl`.
pub(crate) fn cover_url(slug: &str, cover_key: Option<&str>) -> Option<String> {
    cover_key.map(|_| platform::media_url::series_cover_url(slug))
}

/// `IDEMPOTENCY_KEY_RE.test(key)`, else the error every opening throws.
pub(crate) fn check_key(idempotency_key: &str) -> Result<()> {
    if economy::purchases::is_valid_idempotency_key(idempotency_key) {
        Ok(())
    } else {
        Err(Error::msg(ErrorCode::IDEMPOTENCY_CONFLICT, "Invalid Idempotency-Key (8 to 128 characters A-Z, 0-9, _ or -)"))
    }
}

/// `Number.isInteger(quantity) && 1 <= quantity <= 10`, else `INVALID_QUANTITY`.
pub(crate) fn check_quantity(quantity: i64) -> Result<()> {
    if (1..=10).contains(&quantity) {
        Ok(())
    } else {
        Err(Error::app(ErrorCode::INVALID_QUANTITY))
    }
}

/// The client seed must have been chosen after the server seed hash was published.
pub(crate) async fn assert_client_seed_bound(conn: &mut PgConnection, user_id: &str) -> Result<()> {
    let client_seed: Option<Option<String>> =
        sqlx::query_scalar(r#"SELECT "clientSeed" FROM "ServerSeed" WHERE "userId" = $1 AND "revealedAt" IS NULL"#)
            .bind(user_id)
            .fetch_optional(conn)
            .await?;
    match client_seed {
        Some(Some(_)) => Ok(()),
        _ => Err(Error::msg(ErrorCode::CLIENT_SEED_REQUIRED, "Choose your client seed before opening a case.")),
    }
}

/// `x?.trim().slice(0, max) || null`.
pub(crate) fn trimmed_slice(raw: Option<&str>, max: usize) -> Option<String> {
    platform::text::note(raw, max)
}

/// `x?.slice(0, max) || null` (no trim).
pub(crate) fn slice_or_null(raw: Option<&str>, max: usize) -> Option<String> {
    raw.map(|r| platform::text::js_slice(r, max).to_string()).filter(|s| !s.is_empty())
}

/// Write conflict or deadlock (Prisma's P2034).
pub(crate) fn is_write_conflict(e: &Error) -> bool {
    matches!(e, Error::Db(sqlx::Error::Database(d)) if matches!(d.code().as_deref(), Some("40001") | Some("40P01")))
}

/// A serializable value as JSON (serializing our own types never fails; a failure is an internal error).
pub(crate) fn to_json<T: serde::Serialize>(value: &T) -> Result<serde_json::Value> {
    serde_json::to_value(value).map_err(|e| Error::internal(e.to_string()))
}
