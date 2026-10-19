//! Sliding-window rate limiter stored in the database (`src/server/ratelimit.ts`), shared between instances and
//! services. A per-key advisory lock makes the count-then-insert atomic.

use std::time::Duration;

use axum::http::HeaderMap;
use rand::Rng;

use crate::error::{Error, ErrorCode, Result};
use crate::Platform;

/// Openings of any kind, per member: far above what anyone opens by hand.
pub const OPENINGS_PER_MINUTE: i64 = 30;
pub const OPENINGS_PER_HOUR: i64 = 500;

/// `rateLimit(key, max, windowMs)`.
pub async fn rate_limit(p: &Platform, key: &str, max: i64, window: Duration) -> Result<()> {
    let now = p.now();
    let since = now - chrono::Duration::from_std(window).expect("window fits");
    let mut tx = p.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))").bind(key).execute(&mut *tx).await?;
    let recent: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "RateLimitHit" WHERE "key" = $1 AND "at" > $2"#)
        .bind(key)
        .bind(since)
        .fetch_one(&mut *tx)
        .await?;
    if recent >= max {
        return Err(Error::msg(ErrorCode::RATE_LIMITED, "Too many attempts. Try again in a few minutes."));
    }
    sqlx::query(r#"INSERT INTO "RateLimitHit" ("key", "at") VALUES ($1, $2)"#).bind(key).bind(now).execute(&mut *tx).await?;
    tx.commit().await?;
    // Housekeeping: nothing is ever counted beyond a day, so older rows are dropped (on ~1% of calls).
    if rand::thread_rng().gen_bool(0.01) {
        let _ = sqlx::query(r#"DELETE FROM "RateLimitHit" WHERE "at" < $1"#).bind(now - chrono::Duration::days(1)).execute(&p.pool).await;
    }
    Ok(())
}

/// `limitOpenings`: 500 per hour, then 30 per minute.
pub async fn limit_openings(p: &Platform, user_id: &str) -> Result<()> {
    rate_limit(p, &format!("opening-h:{user_id}"), OPENINGS_PER_HOUR, Duration::from_secs(3600)).await?;
    rate_limit(p, &format!("opening-m:{user_id}"), OPENINGS_PER_MINUTE, Duration::from_secs(60)).await
}

/// `clientIp`: the LAST entry of X-Forwarded-For (appended by the reverse proxy), else X-Real-IP, else "local".
pub fn client_ip(headers: &HeaderMap) -> String {
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(last) = header("x-forwarded-for").and_then(|v| v.split(',').next_back()).map(|v| crate::text::js_trim(v).to_string()) {
        if !last.is_empty() {
            return last;
        }
    }
    match header("x-real-ip").map(|v| crate::text::js_trim(v).to_string()) {
        Some(ip) if !ip.is_empty() => ip,
        _ => "local".into(),
    }
}
