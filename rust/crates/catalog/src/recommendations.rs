//! Drops suggested to a member (`src/server/recommendations.ts`): unfinished collections first, then the creators they
//! open from, then what is trending or new, at most two drops per creator.

use std::collections::HashMap;

use chrono::NaiveDateTime;
use economy::draw::SUBSCRIPTION_PROVIDER;
use platform::{Platform, Result};
use serde::Serialize;

use crate::creator::{list_marketplace, list_my_collections, Market};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RecoReason {
    Continue { owned: i64, total: i64 },
    #[serde(rename_all = "camelCase")]
    Creator { display_name: String },
    Trending,
    New,
}

/// What is known about a drop and about how this member relates to it.
#[derive(Debug, Clone, PartialEq)]
pub struct RecoCandidate {
    pub market: Market,
    pub age_days: f64,
    /// Openings of this member in any drop of the same creator.
    pub creator_openings: i64,
    /// Members who paid to open this drop over the last 30 days (each counted once).
    pub recent_openings: i64,
    pub owned: i64,
    pub total: i64,
}

pub const RECO_PER_CREATOR: usize = 2;
const NEW_DAYS: f64 = 14.0;

/// `scoreCandidate`: the score and the strongest reason behind it; `None` for a finished collection.
pub fn score_candidate(c: &RecoCandidate) -> Option<(f64, RecoReason)> {
    if c.total > 0 && c.owned >= c.total {
        return None;
    }
    let mut parts: Vec<(f64, RecoReason)> = Vec::new();
    if c.owned > 0 {
        parts.push((100.0 + 60.0 * (c.owned as f64 / (c.total.max(1)) as f64), RecoReason::Continue { owned: c.owned, total: c.total }));
    }
    if c.creator_openings > 0 {
        parts.push((25.0 * (1.0 + c.creator_openings as f64).log2(), RecoReason::Creator { display_name: c.market.creator.display_name.clone() }));
    }
    if c.recent_openings > 0 {
        parts.push((10.0 * (1.0 + c.recent_openings as f64).log2(), RecoReason::Trending));
    }
    if c.age_days < NEW_DAYS {
        parts.push((15.0 * (1.0 - c.age_days / NEW_DAYS), RecoReason::New));
    }
    if parts.is_empty() {
        return Some((0.0, RecoReason::New));
    }
    let total = parts.iter().fold(0.0, |s, p| s + p.0);
    let mut top = &parts[0];
    for p in &parts[1..] {
        if p.0 > top.0 {
            top = p;
        }
    }
    Some((total, top.1.clone()))
}

/// `pickRecommendations`: best first (ties: the newer drop), at most [`RECO_PER_CREATOR`] per creator.
pub fn pick_recommendations(cands: &[RecoCandidate], limit: usize) -> Vec<(Market, RecoReason)> {
    let mut ranked: Vec<(&Market, f64, RecoReason, f64)> =
        cands.iter().filter_map(|c| score_candidate(c).map(|(s, r)| (&c.market, s, r, c.age_days))).collect();
    // Array.prototype.sort is stable, as is sort_by.
    ranked.sort_by(|a, b| {
        let d = b.1 - a.1;
        let d = if d != 0.0 { d } else { a.3 - b.3 };
        d.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut per_creator: HashMap<&str, usize> = HashMap::new();
    let mut out = Vec::new();
    for (market, _, reason, _) in ranked {
        let n = per_creator.entry(market.creator.handle.as_str()).or_default();
        if *n >= RECO_PER_CREATOR {
            continue;
        }
        *n += 1;
        out.push((market.clone(), reason));
        if out.len() >= limit {
            break;
        }
    }
    out
}

/// A recommended drop: the marketplace item and its reason.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Recommendation {
    #[serde(flatten)]
    pub market: Market,
    pub reason: RecoReason,
}

/// `recommendCases(userId, limit = 6)`. Trending counts members who PAID to open a drop over 30 days (a purchase, or a
/// paid subscription's credits): free openings can be farmed with throwaway accounts.
pub async fn recommend_cases(p: &Platform, user_id: &str, limit: usize) -> Result<Vec<Recommendation>> {
    let now = p.now();
    let since = now - chrono::Duration::days(30);
    let market = list_marketplace(p).await?;
    let meta: Vec<(String, String, NaiveDateTime, String)> = sqlx::query_as(
        r#"SELECT c."slug", c."id", c."createdAt", s."creatorId" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."active" = true AND s."status" = 'LIVE'"#,
    )
    .fetch_all(&p.pool)
    .await?;
    let my_creator: Option<String> = sqlx::query_scalar(r#"SELECT "handle" FROM "Creator" WHERE "userId" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let my_openings: Vec<(String, i64)> =
        sqlx::query_as(r#"SELECT "caseId", count(*) FROM "Opening" WHERE "userId" = $1 GROUP BY "caseId""#).bind(user_id).fetch_all(&p.pool).await?;
    let recent: Vec<(String, String)> = sqlx::query_as(
        r#"SELECT o."caseId", o."userId" FROM "Opening" o JOIN "Purchase" pu ON pu."id" = o."purchaseId" LEFT JOIN "Subscription" su ON su."id" = pu."subscriptionId"
           WHERE o."createdAt" >= $1 AND (pu."amountCents" > 0 OR (pu."provider" = $2 AND su."priceCents" > 0))
           GROUP BY o."caseId", o."userId""#,
    )
    .bind(since)
    .bind(SUBSCRIPTION_PROVIDER)
    .fetch_all(&p.pool)
    .await?;
    let collections = list_my_collections(p, user_id).await?;

    let info: HashMap<&str, &(String, String, NaiveDateTime, String)> = meta.iter().map(|m| (m.0.as_str(), m)).collect();
    let creator_of: HashMap<&str, &str> = meta.iter().map(|m| (m.1.as_str(), m.3.as_str())).collect();
    let mut creator_openings: HashMap<&str, i64> = HashMap::new();
    for (case_id, n) in &my_openings {
        if let Some(cr) = creator_of.get(case_id.as_str()) {
            *creator_openings.entry(cr).or_default() += n;
        }
    }
    let mut recent_by_case: HashMap<&str, i64> = HashMap::new();
    for (case_id, _) in &recent {
        *recent_by_case.entry(case_id.as_str()).or_default() += 1;
    }
    let progress: HashMap<&str, _> = collections.iter().map(|c| (c.slug.as_str(), c)).collect();
    let now_ms = platform::time::millis(&now);

    let cands: Vec<RecoCandidate> = market
        .iter()
        .filter_map(|m| {
            let i = info.get(m.slug.as_str())?;
            // A creator cannot buy their own drops.
            if Some(&m.creator.handle) == my_creator.as_ref() {
                return None;
            }
            let pr = progress.get(m.series.slug.as_str());
            Some(RecoCandidate {
                market: m.clone(),
                age_days: (now_ms - platform::time::millis(&i.2)) as f64 / 86_400_000.0,
                creator_openings: creator_openings.get(i.3.as_str()).copied().unwrap_or(0),
                recent_openings: recent_by_case.get(i.1.as_str()).copied().unwrap_or(0),
                owned: pr.map(|c| c.owned).unwrap_or(0),
                total: pr.map(|c| c.total).unwrap_or(m.series.photo_count as i64),
            })
        })
        .collect();
    Ok(pick_recommendations(&cands, limit).into_iter().map(|(market, reason)| Recommendation { market, reason }).collect())
}
