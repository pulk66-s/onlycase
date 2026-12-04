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

/// `ipBucket`: an IPv4 address as is, an IPv6 address cut to its /64 network (`2001:db8:1:2::/64`), an IPv4-mapped IPv6
/// address as its IPv4 address; anything else (the "local" fallback, a malformed header) unchanged. Only rate-limit keys
/// use it; the connection log keeps the full address.
pub fn ip_bucket(ip: &str) -> String {
    if !ip.contains(':') {
        return ip.to_string();
    }
    let lower = ip.split('%').next().unwrap_or("").to_lowercase();
    let Some(g) = ipv6_groups(&lower) else { return ip.to_string() };
    if g[..5].iter().all(|&x| x == 0) && g[5] == 0xffff {
        return format!("{}.{}.{}.{}", g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255);
    }
    format!("{:x}:{:x}:{:x}:{:x}::/64", g[0], g[1], g[2], g[3])
}

/// The 8 groups of an IPv6 address (with `::` and a dotted IPv4 tail): the same parser as the TypeScript one.
fn ipv6_groups(s: &str) -> Option<[u32; 8]> {
    let mut s = s.to_string();
    let mut tail: Vec<u32> = Vec::new();
    // `/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/`: what follows the last ':' is a dotted quad.
    if let Some(colon) = s.rfind(':') {
        let quad: Vec<&str> = s[colon + 1..].split('.').collect();
        if quad.len() == 4 && quad.iter().all(|q| (1..=3).contains(&q.len()) && q.bytes().all(|c| c.is_ascii_digit())) {
            let bytes: Vec<u32> = quad.iter().map(|q| q.parse().expect("digits")).collect();
            if bytes.iter().any(|&b| b > 255) {
                return None;
            }
            tail = vec![(bytes[0] << 8) | bytes[1], (bytes[2] << 8) | bytes[3]];
            let head = &s[..=colon];
            s = if head.ends_with("::") { head.to_string() } else { head[..head.len() - 1].to_string() };
        }
    }
    let parse = |part: &str| -> Option<Vec<u32>> {
        if part.is_empty() {
            return Some(Vec::new());
        }
        part.split(':')
            .map(|g| ((1..=4).contains(&g.len()) && g.bytes().all(|c| c.is_ascii_hexdigit())).then(|| u32::from_str_radix(g, 16).expect("hex")))
            .collect()
    };
    let halves: Vec<&str> = s.split("::").collect();
    if halves.len() > 2 {
        return None;
    }
    let head = parse(halves[0])?;
    let rest = if halves.len() == 2 { parse(halves[1])? } else { Vec::new() };
    let known = head.len() + rest.len() + tail.len();
    if (halves.len() == 1 && known != 8) || (halves.len() == 2 && known > 7) {
        return None;
    }
    let mut out = [0u32; 8];
    for (slot, v) in out.iter_mut().zip(head.iter().chain(std::iter::repeat_n(&0, 8 - known)).chain(&rest).chain(&tail)) {
        *slot = *v;
    }
    Some(out)
}

/// `limitIp`: the address part of an IP rate-limit key, the bucket of [`client_ip`].
pub fn limit_ip(headers: &HeaderMap) -> String {
    ip_bucket(&client_ip(headers))
}
