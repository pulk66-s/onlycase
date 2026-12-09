//! Case statistics (`src/server/stats.ts`): announced, consolidated (pity included, by simulation) and observed rates,
//! and a member's personal state on a case.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use chrono::NaiveDateTime;
use draw_engine::config::PITY_DISABLED;
use draw_engine::rarity::parse_tiers;
use draw_engine::{legendary_chance, simulate, DrawConfig, PityConfig};
use platform::error::{Error, ErrorCode, Result};
use platform::time::iso;
use platform::Platform;
use serde::Serialize;
use serde_json::Value;

use crate::jsnum;
use crate::limit::apply_due_limit;
use crate::purchases::weekly_spend_cents;
use crate::spend_alert::spend_alert_level;

const SIMULATION_DRAWS: usize = 300_000;
const HISTOGRAM_BUCKET: i64 = 5;

/// `mulberry32`: deterministic pseudo-random generator, so displayed rates don't change from one reload to the next.
pub fn mulberry32(mut seed: u32) -> impl FnMut() -> f64 {
    move || {
        seed = seed.wrapping_add(0x6d2b79f5);
        let mut t = (seed ^ (seed >> 15)).wrapping_mul(1 | seed);
        t = (t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t))) ^ t;
        f64::from(t ^ (t >> 14)) / 4294967296.0
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Bucket {
    pub from: i64,
    pub to: i64,
    #[serde(serialize_with = "jsnum::number")]
    pub share: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Consolidated {
    #[serde(with = "jsnum::vec")]
    pub consolidated_rates: Vec<f64>,
    #[serde(with = "jsnum::option")]
    pub mean_draws_per_legendary: Option<f64>,
    pub histogram: Vec<Bucket>,
}

/// Distribution of "number of openings to get a legendary", in buckets of 5, as proportions. `items` are
/// (gap, weight).
pub fn histogram(items: &[(i64, f64)], max: i64) -> Vec<Bucket> {
    let len = (max + HISTOGRAM_BUCKET - 1) / HISTOGRAM_BUCKET;
    let mut buckets = vec![0.0; len.max(0) as usize];
    let mut total = 0.0;
    for (gap, w) in items {
        let i = ((gap - 1).div_euclid(HISTOGRAM_BUCKET)).min(len - 1);
        buckets[i as usize] += w;
        total += w;
    }
    buckets
        .iter()
        .enumerate()
        .map(|(i, count)| {
            let i = i as i64;
            Bucket { from: i * HISTOGRAM_BUCKET + 1, to: max.min((i + 1) * HISTOGRAM_BUCKET), share: if total != 0.0 { count / total } else { 0.0 } }
        })
        .collect()
}

fn summarize(cfg: &DrawConfig) -> Consolidated {
    let sim = simulate(cfg, SIMULATION_DRAWS, mulberry32(42));
    let gaps = &sim.legendary_gaps;
    let has_legendary = !gaps.is_empty() && cfg.pity.hard < PITY_DISABLED;
    Consolidated {
        consolidated_rates: sim.counts.iter().map(|c| *c as f64 / sim.draws as f64).collect(),
        mean_draws_per_legendary: has_legendary.then(|| gaps.iter().fold(0.0, |a, g| a + f64::from(*g)) / gaps.len() as f64),
        histogram: if has_legendary { histogram(&gaps.iter().map(|g| (i64::from(*g), 1.0)).collect::<Vec<_>>(), cfg.pity.hard) } else { Vec::new() },
    }
}

/// `consolidated(cfg)`: real long-term rates, pity included (simulation of 300 000 draws, cached per configuration).
pub fn consolidated(cfg: &DrawConfig) -> Consolidated {
    static CACHE: OnceLock<Mutex<HashMap<String, Consolidated>>> = OnceLock::new();
    let key = serde_json::to_string(cfg).expect("config serializes");
    let cache = CACHE.get_or_init(Default::default);
    if let Some(s) = cache.lock().unwrap().get(&key) {
        return s.clone();
    }
    let s = summarize(cfg);
    cache.lock().unwrap().insert(key, s.clone());
    s
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CaseRef {
    pub slug: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RarityStats {
    pub key: String,
    pub label: String,
    pub color: String,
    #[serde(serialize_with = "jsnum::number")]
    pub base_rate: f64,
    #[serde(serialize_with = "jsnum::number")]
    pub consolidated_rate: f64,
    pub observed_count: i64,
    #[serde(with = "jsnum::option")]
    pub observed_rate: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegendaryStats {
    #[serde(with = "jsnum::option")]
    pub mean_draws: Option<f64>,
    pub max_draws: Option<i64>,
    pub expected_histogram: Vec<Bucket>,
    pub observed_histogram: Option<Vec<Bucket>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HighlightPhoto {
    pub number: i32,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Highlight {
    pub rarity: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    pub photo: HighlightPhoto,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseStats {
    pub case: CaseRef,
    #[serde(serialize_with = "jsnum::pity")]
    pub pity: PityConfig,
    pub rarities: Vec<RarityStats>,
    pub total_openings: i64,
    pub legendary: LegendaryStats,
    /// Anonymous feed of the latest draws of the two rarest tiers.
    pub recent_highlights: Vec<Highlight>,
}

/// `getCaseStats`: public stats of a case. No personal data.
pub async fn get_case_stats(p: &Platform, case_slug: &str, viewer: Option<&platform::users::User>) -> Result<CaseStats> {
    let kase: Option<(String, String, String, Value, Value, String, String)> = sqlx::query_as(
        r#"SELECT c."id", c."slug", c."name", c."drawConfig", s."rarities", s."status"::text, cr."userId"
           FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId" WHERE c."slug" = $1 AND s."takenDownAt" IS NULL"#,
    )
    .bind(case_slug)
    .fetch_optional(&p.pool)
    .await?;
    // A draft's case is nobody's to see, one in review only its creator's and the moderators' (the case page's rule).
    let (case_id, slug, name, draw_config, rarities, _, _) = kase
        .filter(|k| k.5 != "DRAFT" && !platform::auth::hidden_in_review(p, &k.5, &k.6, viewer))
        .ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let cfg = DrawConfig::parse(&draw_config)?;
    let tiers = parse_tiers(&rarities)?;
    let top_key = &tiers[tiers.len() - 1].key;

    let by_rarity: HashMap<String, i64> =
        sqlx::query_as::<_, (String, i64)>(r#"SELECT "rarity", count(*) FROM "Opening" WHERE "caseId" = $1 GROUP BY "rarity""#)
            .bind(&case_id)
            .fetch_all(&p.pool)
            .await?
            .into_iter()
            .collect();
    let legendary_gaps: Vec<(i32, i64)> = sqlx::query_as(
        r#"SELECT "pityLegendaryBefore", count(*) FROM "Opening" WHERE "caseId" = $1 AND "rarity" = $2 GROUP BY "pityLegendaryBefore""#,
    )
    .bind(&case_id)
    .bind(top_key)
    .fetch_all(&p.pool)
    .await?;
    let highlight_keys: Vec<String> = tiers[tiers.len().saturating_sub(2)..].iter().map(|t| t.key.clone()).collect();
    let highlights: Vec<(String, NaiveDateTime, i32, String)> = sqlx::query_as(
        r#"SELECT o."rarity", o."createdAt", ph."number", ph."title" FROM "Opening" o JOIN "Photo" ph ON ph."id" = o."photoId"
           WHERE o."caseId" = $1 AND o."rarity" = ANY($2) AND ph."hiddenAt" IS NULL ORDER BY o."createdAt" DESC LIMIT 10"#,
    )
    .bind(&case_id)
    .bind(&highlight_keys)
    .fetch_all(&p.pool)
    .await?;

    let counts: Vec<i64> = tiers.iter().map(|t| by_rarity.get(&t.key).copied().unwrap_or(0)).collect();
    let total: i64 = counts.iter().sum();
    let sim = consolidated(&cfg);
    let pity_on = cfg.pity.hard < PITY_DISABLED;
    let observed_gaps = if pity_on {
        histogram(&legendary_gaps.iter().map(|(before, n)| (i64::from(*before) + 1, *n as f64)).collect::<Vec<_>>(), cfg.pity.hard)
    } else {
        Vec::new()
    };
    let top_count = counts[tiers.len() - 1];

    Ok(CaseStats {
        case: CaseRef { slug, name },
        pity: cfg.pity.clone(),
        rarities: tiers
            .iter()
            .enumerate()
            .map(|(i, t)| RarityStats {
                key: t.key.clone(),
                label: t.label.clone(),
                color: t.color.clone(),
                base_rate: cfg.rates[i],
                consolidated_rate: sim.consolidated_rates[i],
                observed_count: counts[i],
                observed_rate: (total != 0).then(|| counts[i] as f64 / total as f64),
            })
            .collect(),
        total_openings: total,
        legendary: LegendaryStats {
            mean_draws: sim.mean_draws_per_legendary,
            max_draws: pity_on.then_some(cfg.pity.hard),
            expected_histogram: sim.histogram,
            observed_histogram: (top_count != 0 && pity_on).then_some(observed_gaps),
        },
        recent_highlights: highlights
            .into_iter()
            .map(|(rarity, created_at, number, title)| Highlight { rarity, created_at, photo: HighlightPhoto { number, title } })
            .collect(),
    })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserCaseState {
    pub pity: draw_engine::Pity,
    pub legendary_guaranteed_in: i64,
    pub rare_guaranteed_in: i64,
    #[serde(serialize_with = "jsnum::number")]
    pub next_legendary_chance: f64,
    pub soft_pity_active: bool,
    pub weekly_spent_cents: i64,
    pub weekly_spend_limit_cents: Option<i32>,
    pub spend_alert: Option<&'static str>,
    #[serde(with = "iso::option")]
    pub self_excluded_until: Option<NaiveDateTime>,
}

/// `getUserCaseState`: a member's state on a case: pity, next legendary chance, spending. `draw_config` is the
/// case's `drawConfig` column.
pub async fn get_user_case_state(p: &Platform, user_id: &str, case_id: &str, draw_config: &Value) -> Result<UserCaseState> {
    let cfg = DrawConfig::parse(draw_config)?;
    let now = p.now();
    let mut conn = p.pool.acquire().await?;
    apply_due_limit(&mut conn, user_id, now).await?;
    let row: Option<(i32, i32)> = sqlx::query_as(r#"SELECT "sinceLegendary", "sinceRare" FROM "PityState" WHERE "userId" = $1 AND "caseId" = $2"#)
        .bind(user_id)
        .bind(case_id)
        .fetch_optional(&mut *conn)
        .await?;
    let (limit, excluded): (Option<i32>, Option<NaiveDateTime>) =
        sqlx::query_as(r#"SELECT "weeklySpendLimitCents", "selfExcludedUntil" FROM "User" WHERE "id" = $1"#)
            .bind(user_id)
            .fetch_optional(&mut *conn)
            .await?
            .ok_or_else(|| Error::internal("No User found"))?;
    let spent = weekly_spend_cents(&mut conn, user_id, now).await?;
    let (since_legendary, since_rare) = row.unwrap_or((0, 0));
    let pity = draw_engine::Pity { since_legendary, since_rare };
    Ok(UserCaseState {
        pity,
        legendary_guaranteed_in: cfg.pity.hard - i64::from(since_legendary),
        rare_guaranteed_in: cfg.pity.rare_every - i64::from(since_rare),
        next_legendary_chance: legendary_chance(pity, &cfg),
        soft_pity_active: i64::from(since_legendary) + 1 > cfg.pity.soft_start,
        weekly_spent_cents: spent,
        weekly_spend_limit_cents: limit,
        spend_alert: spend_alert_level(spent, limit.map(i64::from)),
        self_excluded_until: excluded.filter(|u| *u > now),
    })
}
