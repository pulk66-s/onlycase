//! Overview for moderators (`src/server/admin-dashboard.ts`): what is waiting (and for how long), how fast it is
//! handled, and how the platform is doing.

use std::collections::BTreeMap;

use chrono::{DateTime, NaiveDateTime, Utc};
use economy::draw::FREE_PROVIDERS;
use platform::{Platform, Result};
use serde::Serialize;
use serde_json::Value;

const DAY_MS: i64 = 86_400_000;
/// Reasons that hide a photo at once: they are the urgent ones in the queue.
const URGENT: [&str; 3] = ["MINOR", "NON_CONSENSUAL", "ILLEGAL"];

/// A JavaScript number as JSON: integers without a decimal part (`1`, not `1.0`), like `JSON.stringify`.
pub fn js_num(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0 {
        Value::from(x as i64)
    } else {
        serde_json::Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
    }
}

fn js_opt(x: Option<f64>) -> Value {
    x.map(js_num).unwrap_or(Value::Null)
}

/// `trend` (src/lib/dashboard.ts): change between two periods as a ratio (0.25 = +25 %); null without a previous value.
pub fn trend(current: f64, previous: f64) -> Option<f64> {
    (previous > 0.0).then(|| (current - previous) / previous)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DayPoint {
    pub day: String,
    pub value: f64,
}

/// `fillDays` (src/lib/dashboard.ts): every UTC day of the window gets a point, 0 where nothing happened.
pub fn fill_days(rows: &[(DateTime<Utc>, f64)], days: i64, now: NaiveDateTime) -> Vec<(String, f64)> {
    let key = |d: &DateTime<Utc>| d.format("%Y-%m-%d").to_string();
    let by_day: BTreeMap<String, f64> = rows.iter().map(|(d, v)| (key(d), *v)).collect();
    let start = now.date().and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp_millis() - (days - 1) * DAY_MS;
    (0..days)
        .map(|i| {
            let day = key(&DateTime::from_timestamp_millis(start + i * DAY_MS).unwrap());
            let value = by_day.get(&day).copied().unwrap_or(0.0);
            (day, value)
        })
        .collect()
}

fn avg(xs: &[f64]) -> Option<f64> {
    (!xs.is_empty()).then(|| xs.iter().fold(0.0, |a, b| a + b) / xs.len() as f64)
}

fn points(rows: Vec<(DateTime<Utc>, i64)>, now: NaiveDateTime) -> Value {
    let rows: Vec<(DateTime<Utc>, f64)> = rows.into_iter().map(|(d, v)| (d, v as f64)).collect();
    Value::Array(fill_days(&rows, 14, now).into_iter().map(|(day, value)| serde_json::json!({ "day": day, "value": js_num(value) })).collect())
}

/// `adminDashboard`.
pub async fn admin_dashboard(p: &Platform) -> Result<Value> {
    let now = p.now();
    let ms = |days: i64| now - chrono::Duration::milliseconds(days * DAY_MS);
    let (d7, d14, d30) = (ms(7), ms(14), ms(30));
    let free: Vec<String> = FREE_PROVIDERS.iter().map(|s| s.to_string()).collect();
    let pool = &p.pool;

    let pending_series: Vec<(Option<NaiveDateTime>, NaiveDateTime)> =
        sqlx::query_as(r#"SELECT "rightsAttestedAt", "createdAt" FROM "Series" WHERE "status" = 'IN_REVIEW'"#).fetch_all(pool).await?;
    // Photos added to live collections: one item to review per collection (its oldest waiting photo).
    let pending_photos: Vec<NaiveDateTime> =
        sqlx::query_scalar(r#"SELECT min("pendingAt") FROM "Photo" WHERE "pendingAt" IS NOT NULL GROUP BY "seriesId""#).fetch_all(pool).await?;
    let open_photo_reports: i64 = sqlx::query_scalar(r#"SELECT count(DISTINCT "photoId") FROM "Report" WHERE "status" = 'OPEN'"#).fetch_one(pool).await?;
    let urgent: Vec<String> = URGENT.iter().map(|s| s.to_string()).collect();
    let urgent_photo_reports: i64 =
        sqlx::query_scalar(r#"SELECT count(DISTINCT "photoId") FROM "Report" WHERE "status" = 'OPEN' AND "reason"::text = ANY($1)"#).bind(&urgent).fetch_one(pool).await?;
    let oldest_photo: Option<NaiveDateTime> =
        sqlx::query_scalar(r#"SELECT "createdAt" FROM "Report" WHERE "status" = 'OPEN' ORDER BY "createdAt" ASC LIMIT 1"#).fetch_optional(pool).await?;
    let open_series_reports: i64 = sqlx::query_scalar(r#"SELECT count(DISTINCT "seriesId") FROM "SeriesReport" WHERE "status" = 'OPEN'"#).fetch_one(pool).await?;
    let urgent_series_reports: i64 =
        sqlx::query_scalar(r#"SELECT count(DISTINCT "seriesId") FROM "SeriesReport" WHERE "status" = 'OPEN' AND "reason"::text = ANY($1)"#).bind(&urgent).fetch_one(pool).await?;
    let oldest_series: Option<NaiveDateTime> =
        sqlx::query_scalar(r#"SELECT "createdAt" FROM "SeriesReport" WHERE "status" = 'OPEN' ORDER BY "createdAt" ASC LIMIT 1"#).fetch_optional(pool).await?;
    let open_message_reports: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "MessageReport" WHERE "status" = 'OPEN'"#).fetch_one(pool).await?;
    let oldest_message: Option<NaiveDateTime> =
        sqlx::query_scalar(r#"SELECT "createdAt" FROM "MessageReport" WHERE "status" = 'OPEN' ORDER BY "createdAt" ASC LIMIT 1"#).fetch_optional(pool).await?;
    let resolved_photo: Vec<(NaiveDateTime, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "createdAt", "resolvedAt" FROM "Report" WHERE "resolvedAt" >= $1"#).bind(d30).fetch_all(pool).await?;
    let resolved_series: Vec<(NaiveDateTime, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "createdAt", "resolvedAt" FROM "SeriesReport" WHERE "resolvedAt" >= $1"#).bind(d30).fetch_all(pool).await?;
    let resolved_message: Vec<(NaiveDateTime, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "createdAt", "resolvedAt" FROM "MessageReport" WHERE "resolvedAt" >= $1"#).bind(d30).fetch_all(pool).await?;
    let actions_by_type: Vec<(String, i64)> =
        sqlx::query_as(r#"SELECT "action"::text, count(*) FROM "ModerationLog" WHERE "createdAt" >= $1 GROUP BY "action""#).bind(d7).fetch_all(pool).await?;
    let count = |sql: &'static str| async move { sqlx::query_scalar::<_, i64>(sql).fetch_one(pool).await };
    let banned = count(r#"SELECT count(*) FROM "User" WHERE "bannedAt" IS NOT NULL"#).await?;
    let hidden_photos = count(r#"SELECT count(*) FROM "Photo" WHERE "hiddenAt" IS NOT NULL"#).await?;
    let suspended_series = count(r#"SELECT count(*) FROM "Series" WHERE "status" = 'SUSPENDED'"#).await?;
    let users = count(r#"SELECT count(*) FROM "User" WHERE "deletedAt" IS NULL"#).await?;
    let new_users7: i64 =
        sqlx::query_scalar(r#"SELECT count(*) FROM "User" WHERE "createdAt" >= $1 AND "deletedAt" IS NULL"#).bind(d7).fetch_one(pool).await?;
    let new_users14: i64 =
        sqlx::query_scalar(r#"SELECT count(*) FROM "User" WHERE "createdAt" >= $1 AND "createdAt" < $2"#).bind(d14).bind(d7).fetch_one(pool).await?;
    let creators = count(r#"SELECT count(*) FROM "Creator" WHERE "active" = true"#).await?;
    let live_series = count(r#"SELECT count(*) FROM "Series" WHERE "status" = 'LIVE'"#).await?;
    let (rev7, purchases7): (Option<i64>, i64) = sqlx::query_as(
        r#"SELECT SUM("amountCents")::bigint, count(*) FROM "Purchase" WHERE "status" = 'FULFILLED' AND NOT ("provider" = ANY($1)) AND "createdAt" >= $2"#,
    )
    .bind(&free)
    .bind(d7)
    .fetch_one(pool)
    .await?;
    let rev14: Option<i64> = sqlx::query_scalar(
        r#"SELECT SUM("amountCents")::bigint FROM "Purchase" WHERE "status" = 'FULFILLED' AND NOT ("provider" = ANY($1)) AND "createdAt" >= $2 AND "createdAt" < $3"#,
    )
    .bind(&free)
    .bind(d14)
    .bind(d7)
    .fetch_one(pool)
    .await?;
    let openings7: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Opening" WHERE "createdAt" >= $1"#).bind(d7).fetch_one(pool).await?;
    let openings14: i64 =
        sqlx::query_scalar(r#"SELECT count(*) FROM "Opening" WHERE "createdAt" >= $1 AND "createdAt" < $2"#).bind(d14).bind(d7).fetch_one(pool).await?;
    let daily = |sql: &'static str| async move { sqlx::query_as::<_, (DateTime<Utc>, i64)>(sql).bind(d14).fetch_all(pool).await };
    let daily_users = daily(r#"SELECT date_trunc('day', "createdAt" AT TIME ZONE 'UTC') AS day, COUNT(*)::bigint AS value FROM "User" WHERE "createdAt" >= $1 GROUP BY 1"#).await?;
    let daily_revenue: Vec<(DateTime<Utc>, i64)> = sqlx::query_as(
        r#"SELECT date_trunc('day', "createdAt" AT TIME ZONE 'UTC') AS day, COALESCE(SUM("amountCents"), 0)::bigint AS value FROM "Purchase"
           WHERE "status" = 'FULFILLED' AND "provider" <> ALL($2) AND "createdAt" >= $1 GROUP BY 1"#,
    )
    .bind(d14)
    .bind(&free)
    .fetch_all(pool)
    .await?;
    let daily_openings =
        daily(r#"SELECT date_trunc('day', "createdAt" AT TIME ZONE 'UTC') AS day, COUNT(*)::bigint AS value FROM "Opening" WHERE "createdAt" >= $1 GROUP BY 1"#).await?;
    let access_requests = count(r#"SELECT count(*) FROM "AccessRequest" WHERE "status" = 'PENDING'"#).await?;
    let oldest_access: Option<NaiveDateTime> =
        sqlx::query_scalar(r#"SELECT "createdAt" FROM "AccessRequest" WHERE "status" = 'PENDING' ORDER BY "createdAt" ASC LIMIT 1"#).fetch_optional(pool).await?;

    let now_ms = now.and_utc().timestamp_millis();
    let age_days = |d: Option<NaiveDateTime>| -> Value {
        d.map(|d| Value::from((now_ms - d.and_utc().timestamp_millis()).div_euclid(DAY_MS))).unwrap_or(Value::Null)
    };
    let hours = |rows: &[(NaiveDateTime, Option<NaiveDateTime>)]| -> Option<f64> {
        let xs: Vec<f64> = rows
            .iter()
            .filter_map(|(c, r)| r.map(|r| (r.and_utc().timestamp_millis() - c.and_utc().timestamp_millis()) as f64 / 3_600_000.0))
            .collect();
        avg(&xs)
    };
    let mut submitted: Vec<NaiveDateTime> = pending_series.iter().map(|(attested, created)| attested.unwrap_or(*created)).chain(pending_photos.iter().copied()).collect();
    submitted.sort();
    let actions: serde_json::Map<String, Value> = actions_by_type.into_iter().map(|(a, n)| (a, Value::from(n))).collect();
    let rev7 = rev7.unwrap_or(0);
    let rev14 = rev14.unwrap_or(0);

    Ok(serde_json::json!({
        "queues": {
            "pendingSeries": pending_series.len() + pending_photos.len(), "pendingSeriesOldestDays": age_days(submitted.first().copied()),
            "photoReports": open_photo_reports, "urgentPhotoReports": urgent_photo_reports, "photoReportsOldestDays": age_days(oldest_photo),
            "seriesReports": open_series_reports, "urgentSeriesReports": urgent_series_reports, "seriesReportsOldestDays": age_days(oldest_series),
            "messageReports": open_message_reports, "messageReportsOldestDays": age_days(oldest_message),
            "accessRequests": access_requests, "accessRequestsOldestDays": age_days(oldest_access),
        },
        "moderation": {
            "avgPhotoResolutionHours": js_opt(hours(&resolved_photo)), "avgSeriesResolutionHours": js_opt(hours(&resolved_series)),
            "avgMessageResolutionHours": js_opt(hours(&resolved_message)),
            "handledLast30Days": resolved_photo.len() + resolved_series.len() + resolved_message.len(),
            "actionsLast7Days": actions,
            "banned": banned, "hiddenPhotos": hidden_photos, "suspendedSeries": suspended_series,
        },
        "platform": {
            "users": users, "creators": creators, "liveSeries": live_series,
            "newUsers7": new_users7, "newUsersTrend": js_opt(trend(new_users7 as f64, new_users14 as f64)),
            "revenue7Cents": rev7, "revenueTrend": js_opt(trend(rev7 as f64, rev14 as f64)),
            "purchases7": purchases7,
            "openings7": openings7, "openingsTrend": js_opt(trend(openings7 as f64, openings14 as f64)),
        },
        "daily": { "newUsers": points(daily_users, now), "revenueCents": points(daily_revenue, now), "openings": points(daily_openings, now) },
    }))
}
