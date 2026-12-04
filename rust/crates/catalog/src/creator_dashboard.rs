//! Sales dashboard of a creator (`src/server/creator-dashboard.ts`): the last `days` days against the previous period,
//! a per-day curve, the best sellers and the audience. Only paid purchases count; the share is the indicative revenue
//! share.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use economy::draw::FREE_PROVIDERS;
use economy::revenue_share::{creator_share_of_sales, ShareConfig};
use platform::{Error, ErrorCode, Platform, Result};
use serde::Serialize;

use crate::dashboard::{fill_days, trend, DayPoint};
use crate::util::{js_num, js_num_opt, js_round};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Audience {
    pub buyers: i64,
    pub new_buyers: i64,
    #[serde(serialize_with = "js_num")]
    pub repeat_rate: f64,
    pub completions: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BestSeller {
    pub name: String,
    pub purchases: i64,
    pub revenue_cents: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatorDashboard {
    pub days: i64,
    pub revenue_cents: i64,
    pub share_cents: i64,
    #[serde(serialize_with = "js_num_opt")]
    pub revenue_trend: Option<f64>,
    pub purchases: i64,
    #[serde(serialize_with = "js_num_opt")]
    pub purchases_trend: Option<f64>,
    pub openings: i64,
    #[serde(serialize_with = "js_num_opt")]
    pub openings_trend: Option<f64>,
    pub average_basket_cents: i64,
    pub audience: Audience,
    pub daily_revenue: Vec<DayPoint>,
    pub daily_purchases: Vec<DayPoint>,
    pub best_sellers: Vec<BestSeller>,
}

const PAID: &str = r#"p."status" = 'FULFILLED' AND NOT (p."provider" = ANY($2)) AND s."creatorId" = $1"#;
const FROM_PURCHASES: &str = r#"FROM "Purchase" p JOIN "Case" c ON c."id" = p."caseId" JOIN "Series" s ON s."id" = c."seriesId""#;

/// `creatorDashboard(userId, days)`.
pub async fn creator_dashboard(p: &Platform, user_id: &str, days: i64) -> Result<CreatorDashboard> {
    let creator: Option<(String, i32)> =
        sqlx::query_as(r#"SELECT "id", "revenueShareBps" FROM "Creator" WHERE "userId" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let (creator_id, share_bps) = creator.ok_or(Error::app(ErrorCode::CREATOR_REQUIRED))?;
    let now = p.now();
    let since = now - chrono::Duration::days(days);
    let before = since - chrono::Duration::days(days);
    let free: Vec<String> = FREE_PROVIDERS.iter().map(|s| s.to_string()).collect();

    let period = |from: &'static str| format!(r#"SELECT COALESCE(SUM(p."amountCents"), 0)::bigint, count(*) {FROM_PURCHASES} WHERE {PAID} {from}"#);
    let (revenue, purchases): (i64, i64) =
        sqlx::query_as(&period(r#"AND p."createdAt" >= $3"#)).bind(&creator_id).bind(&free).bind(since).fetch_one(&p.pool).await?;
    let (prev_revenue, prev_purchases): (i64, i64) = sqlx::query_as(&period(r#"AND p."createdAt" >= $3 AND p."createdAt" < $4"#))
        .bind(&creator_id)
        .bind(&free)
        .bind(before)
        .bind(since)
        .fetch_one(&p.pool)
        .await?;
    // The share is taken per purchase, excluding VAT (the invoiced one when there is an invoice) and PSP fees.
    let sales: Vec<(i64, Option<i64>, i64)> = sqlx::query_as(&format!(
        r#"SELECT p."amountCents"::bigint, i."netCents"::bigint, count(*) {FROM_PURCHASES} LEFT JOIN "Invoice" i ON i."purchaseId" = p."id"
           WHERE {PAID} AND p."createdAt" >= $3 GROUP BY 1, 2"#
    ))
    .bind(&creator_id)
    .bind(&free)
    .bind(since)
    .fetch_all(&p.pool)
    .await?;
    let daily: Vec<(DateTime<Utc>, i64, i64)> = sqlx::query_as(&format!(
        r#"SELECT date_trunc('day', p."createdAt" AT TIME ZONE 'UTC') AS day, COALESCE(SUM(p."amountCents"), 0)::bigint, COUNT(*)
           {FROM_PURCHASES} WHERE {PAID} AND p."createdAt" >= $3 GROUP BY 1"#
    ))
    .bind(&creator_id)
    .bind(&free)
    .bind(since)
    .fetch_all(&p.pool)
    .await?;
    let per_case: Vec<(String, i64, i64)> = sqlx::query_as(&format!(
        r#"SELECT p."caseId", COALESCE(SUM(p."amountCents"), 0)::bigint, count(*) {FROM_PURCHASES} WHERE {PAID} AND p."createdAt" >= $3 GROUP BY p."caseId""#
    ))
    .bind(&creator_id)
    .bind(&free)
    .bind(since)
    .fetch_all(&p.pool)
    .await?;
    let openings_in = |cond: &'static str| {
        format!(
            r#"SELECT count(*) FROM "Opening" o JOIN "Case" c ON c."id" = o."caseId" JOIN "Series" s ON s."id" = c."seriesId" WHERE s."creatorId" = $1 {cond}"#
        )
    };
    let openings_cur: i64 = sqlx::query_scalar(&openings_in(r#"AND o."createdAt" >= $2"#)).bind(&creator_id).bind(since).fetch_one(&p.pool).await?;
    let openings_prev: i64 =
        sqlx::query_scalar(&openings_in(r#"AND o."createdAt" >= $2 AND o."createdAt" < $3"#)).bind(&creator_id).bind(before).bind(since).fetch_one(&p.pool).await?;
    let buyers_all: Vec<(String, i64, chrono::NaiveDateTime)> =
        sqlx::query_as(&format!(r#"SELECT p."userId", count(*), min(p."createdAt") {FROM_PURCHASES} WHERE {PAID} GROUP BY p."userId""#))
            .bind(&creator_id)
            .bind(&free)
            .fetch_all(&p.pool)
            .await?;
    let completions: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "SeriesCompletion" sc JOIN "Series" s ON s."id" = sc."seriesId" WHERE s."creatorId" = $1"#)
        .bind(&creator_id)
        .fetch_one(&p.pool)
        .await?;

    let case_ids: Vec<String> = per_case.iter().map(|c| c.0.clone()).collect();
    let names: HashMap<String, String> = sqlx::query_as::<_, (String, String, String)>(
        r#"SELECT c."id", c."name", s."title" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."id" = ANY($1)"#,
    )
    .bind(&case_ids)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .map(|(id, name, title)| (id, format!("{title} · {name}")))
    .collect();

    let buyers = buyers_all.len() as i64;
    let repeat = buyers_all.iter().filter(|b| b.1 >= 2).count() as i64;
    let new_buyers = buyers_all.iter().filter(|b| b.2 >= since).count() as i64;
    let daily_revenue: Vec<_> = daily.iter().map(|d| (d.0.naive_utc(), d.1 as f64)).collect();
    let daily_purchases: Vec<_> = daily.iter().map(|d| (d.0.naive_utc(), d.2 as f64)).collect();
    let mut best: Vec<BestSeller> = per_case
        .iter()
        .map(|(id, sum, n)| BestSeller { name: names.get(id).cloned().unwrap_or_else(|| "?".into()), purchases: *n, revenue_cents: *sum })
        .collect();
    best.sort_by_key(|b| std::cmp::Reverse(b.revenue_cents));
    best.truncate(5);

    Ok(CreatorDashboard {
        days,
        revenue_cents: revenue,
        share_cents: creator_share_of_sales(&sales, share_bps, &ShareConfig::from_settings(&p.settings)),
        revenue_trend: trend(revenue as f64, prev_revenue as f64),
        purchases,
        purchases_trend: trend(purchases as f64, prev_purchases as f64),
        openings: openings_cur,
        openings_trend: trend(openings_cur as f64, openings_prev as f64),
        average_basket_cents: if purchases > 0 { js_round(revenue as f64 / purchases as f64) as i64 } else { 0 },
        audience: Audience { buyers, new_buyers, repeat_rate: if buyers > 0 { repeat as f64 / buyers as f64 } else { 0.0 }, completions },
        daily_revenue: fill_days(&daily_revenue, days, now),
        daily_purchases: fill_days(&daily_purchases, days, now),
        best_sellers: best,
    })
}
