//! The member's profile and settings (`src/server/profile.ts`): profile and statistics, weekly spending limit with its
//! cooling-off delay, opening history, username, password, data export, self-exclusion, withdrawal waiver, terms.

use std::collections::HashMap;

use chrono::NaiveDateTime;
use draw_engine::rarity::{fx_level, parse_tiers};
use economy::company::{terms_outdated, terms_version_for};
use economy::draw::FREE_PROVIDERS;
use economy::limit::apply_due_limit;
use economy::purchases::weekly_spend_cents;
use mail::{mails, send_mail};
use platform::password::{assert_strong_password, hash_password, verify_password};
use platform::time::iso;
use platform::users::{User, USER_COLUMNS};
use platform::{vars, Error, ErrorCode, Platform, Result};
use serde::Serialize;
use sqlx::{Postgres, QueryBuilder};

/// Cap on the weekly limit the user can set for themselves (500 €).
pub const MAX_WEEKLY_LIMIT_CENTS: i64 = 50_000;
/// Delay before a raised spending limit takes effect.
pub const LIMIT_RAISE_DELAY_MS: i64 = economy::limit::LIMIT_RAISE_DELAY_HOURS * 3_600_000;
/// Durations offered for self-exclusion, in days.
pub const SELF_EXCLUSION_DAYS: [i64; 4] = [7, 30, 90, 180];

async fn user_row(p: &Platform, user_id: &str) -> Result<User> {
    Ok(sqlx::query_as(&format!(r#"SELECT {USER_COLUMNS} FROM "User" u WHERE u."id" = $1"#)).bind(user_id).fetch_one(&p.pool).await?)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TierRef {
    pub label: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileStats {
    pub openings: i64,
    pub purchases: i64,
    pub total_spent_cents: i64,
    pub distinct_photos: i64,
    pub total_photos: i64,
    pub shards: i64,
    pub completed_series: i64,
    pub best_rarity: Option<TierRef>,
    pub counts_by_level: [i64; 5],
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingLimit {
    pub cents: i32,
    #[serde(with = "iso")]
    pub effective_at: NaiveDateTime,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub username: String,
    pub role: String,
    pub email: String,
    #[serde(with = "iso")]
    pub member_since: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub age_verified_at: Option<NaiveDateTime>,
    /// Latest age check at the provider (`ageCheckStatus`, null = never started); `ageCheckAvailable` = an age provider is
    /// configured (`catalog::age_verification::age_check_state`).
    #[serde(flatten)]
    pub age_check: catalog::age_verification::AgeCheckState,
    #[serde(with = "iso::option")]
    pub email_verified_at: Option<NaiveDateTime>,
    pub withdrawal_waived: bool,
    pub terms_outdated: bool,
    pub has_password: bool,
    pub google_linked: bool,
    pub spend_alert: Option<&'static str>,
    pub spend_alert_emails: bool,
    #[serde(with = "iso::option")]
    pub self_excluded_until: Option<NaiveDateTime>,
    pub weekly_spend_limit_cents: Option<i32>,
    pub pending_limit: Option<PendingLimit>,
    pub max_weekly_limit_cents: i64,
    pub weekly_spent_cents: i64,
    /// Onboarding tips already seen, and whether the member turned them off (`src/lib/tips.ts`).
    pub tips_seen: Vec<String>,
    pub tips_off: bool,
    pub stats: ProfileStats,
}

/// `getProfile`: the profile, its spending state and the statistics (applies a due limit raise first).
pub async fn get_profile(p: &Platform, user_id: &str) -> Result<Profile> {
    let now = p.now();
    apply_due_limit(&mut *p.pool.acquire().await?, user_id, now).await?;
    let user = user_row(p, user_id).await?;
    let spent_week = weekly_spend_cents(&mut *p.pool.acquire().await?, user_id, now).await?;
    let spent_total: i64 = sqlx::query_scalar(r#"SELECT COALESCE(SUM("amountCents"), 0)::bigint FROM "Purchase" WHERE "userId" = $1 AND "status" IN ('PAID', 'FULFILLED')"#)
        .bind(user_id)
        .fetch_one(&p.pool)
        .await?;
    let free: Vec<String> = FREE_PROVIDERS.iter().map(|s| s.to_string()).collect();
    let purchases: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Purchase" WHERE "userId" = $1 AND "status" = 'FULFILLED' AND NOT ("provider" = ANY($2))"#)
        .bind(user_id)
        .bind(&free)
        .fetch_one(&p.pool)
        .await?;
    let by_rarity: Vec<(String, String, i64)> =
        sqlx::query_as(r#"SELECT "caseId", "rarity", count(*) FROM "Opening" WHERE "userId" = $1 GROUP BY "caseId", "rarity" ORDER BY "caseId", "rarity""#)
            .bind(user_id)
            .fetch_all(&p.pool)
            .await?;
    let (distinct_photos, total_photos): (i64, i64) =
        sqlx::query_as(r#"SELECT count(*), COALESCE(SUM("quantity"), 0)::bigint FROM "InventoryItem" WHERE "userId" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    let shards: i64 = sqlx::query_scalar(r#"SELECT COALESCE(SUM("balance"), 0)::bigint FROM "ShardBalance" WHERE "userId" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    let completed_series: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "SeriesCompletion" WHERE "userId" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    let age_check = catalog::age_verification::age_check_state(p, user_id, user.age_verified_at).await?;

    // Rarities are specific to each collection: they are ranked by relative level (0 = most common … 4 = rarest).
    let case_ids: Vec<String> = by_rarity.iter().map(|(c, _, _)| c.clone()).collect();
    let tiers_by_case: HashMap<String, serde_json::Value> = sqlx::query_as::<_, (String, serde_json::Value)>(
        r#"SELECT c."id", s."rarities" FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" WHERE c."id" = ANY($1)"#,
    )
    .bind(&case_ids)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .collect();
    let mut counts_by_level = [0i64; 5];
    let mut best: Option<(TierRef, u8)> = None;
    for (case_id, rarity, count) in &by_rarity {
        let tiers = parse_tiers(&tiers_by_case[case_id])?;
        let i = tiers.iter().position(|t| &t.key == rarity).unwrap_or(0);
        let level = fx_level(i, tiers.len());
        counts_by_level[level as usize] += count;
        if best.as_ref().is_none_or(|(_, l)| level > *l) {
            best = Some((TierRef { label: tiers[i].label.clone(), color: tiers[i].color.clone() }, level));
        }
    }
    let openings = counts_by_level.iter().sum();
    let tips = crate::tips::read_tips(p, user_id).await?;
    Ok(Profile {
        username: user.username,
        role: user.role,
        email: user.email,
        member_since: user.created_at,
        age_verified_at: user.age_verified_at,
        age_check,
        email_verified_at: user.email_verified_at,
        withdrawal_waived: user.withdrawal_waived_at.is_some(),
        terms_outdated: terms_outdated(user.terms_version.as_deref(), &user.locale),
        has_password: user.password_hash.is_some(),
        google_linked: user.google_id.is_some(),
        spend_alert: economy::spend_alert::spend_alert_level(spent_week, user.weekly_spend_limit_cents.map(i64::from)),
        spend_alert_emails: user.spend_alert_emails,
        self_excluded_until: user.self_excluded_until.filter(|until| *until > now),
        weekly_spend_limit_cents: user.weekly_spend_limit_cents,
        pending_limit: match (user.pending_weekly_spend_limit_cents, user.pending_limit_at) {
            (Some(cents), Some(effective_at)) => Some(PendingLimit { cents, effective_at }),
            _ => None,
        },
        max_weekly_limit_cents: MAX_WEEKLY_LIMIT_CENTS,
        weekly_spent_cents: spent_week,
        tips_seen: tips.tips_seen,
        tips_off: tips.tips_off,
        stats: ProfileStats {
            openings,
            purchases,
            total_spent_cents: spent_total,
            distinct_photos,
            total_photos,
            shards,
            completed_series,
            best_rarity: best.map(|(t, _)| t),
            counts_by_level,
        },
    })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitState {
    pub weekly_spend_limit_cents: i64,
    pub pending_limit: Option<PendingLimitCents>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingLimitCents {
    pub cents: i64,
    #[serde(with = "iso")]
    pub effective_at: NaiveDateTime,
}

/// `setWeeklyLimit`: a first limit or a lower one applies at once (and cancels a pending raise); a raise only applies
/// after 48 h. `None` or more than 500 € is refused.
pub async fn set_weekly_limit(p: &Platform, user_id: &str, cents: Option<i64>) -> Result<LimitState> {
    let now = p.now();
    apply_due_limit(&mut *p.pool.acquire().await?, user_id, now).await?;
    let current: Option<i32> = sqlx::query_scalar(r#"SELECT "weeklySpendLimitCents" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    let cents = match cents {
        Some(c) if c <= MAX_WEEKLY_LIMIT_CENTS => c,
        _ => return Err(Error::with_vars(ErrorCode::INVALID_LIMIT, "The limit must be between 0 and {max} €.", vars! { "max" => MAX_WEEKLY_LIMIT_CENTS / 100 })),
    };
    if let Some(current) = current.filter(|c| cents > i64::from(*c)) {
        let effective_at = now + chrono::Duration::milliseconds(LIMIT_RAISE_DELAY_MS);
        sqlx::query(r#"UPDATE "User" SET "pendingWeeklySpendLimitCents" = $2, "pendingLimitAt" = $3 WHERE "id" = $1"#)
            .bind(user_id)
            .bind(cents as i32)
            .bind(effective_at)
            .execute(&p.pool)
            .await?;
        return Ok(LimitState { weekly_spend_limit_cents: i64::from(current), pending_limit: Some(PendingLimitCents { cents, effective_at }) });
    }
    sqlx::query(r#"UPDATE "User" SET "weeklySpendLimitCents" = $2, "pendingWeeklySpendLimitCents" = NULL, "pendingLimitAt" = NULL WHERE "id" = $1"#)
        .bind(user_id)
        .bind(cents as i32)
        .execute(&p.pool)
        .await?;
    Ok(LimitState { weekly_spend_limit_cents: cents, pending_limit: None })
}

/// Query of the history (`HistoryQuery`).
#[derive(Debug, Clone, Default)]
pub struct HistoryQuery {
    pub page: Option<i64>,
    pub page_size: Option<i64>,
    pub q: Option<String>,
    pub only_new: bool,
    pub bundle: bool,
    pub from: Option<NaiveDateTime>,
    pub to: Option<NaiveDateTime>,
    /// "asc" or "desc" (default).
    pub order: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PhotoRef {
    pub number: i32,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryLine {
    pub id: String,
    #[serde(with = "iso")]
    pub at: NaiveDateTime,
    pub rarity: TierRef,
    pub photo: PhotoRef,
    pub case_name: String,
    pub is_new: bool,
    pub foil: bool,
    pub shards_gained: i32,
    pub nonce: i32,
    pub bundle: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    pub openings: Vec<HistoryLine>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct HistoryRow {
    id: String,
    created_at: NaiveDateTime,
    rarity: String,
    number: i32,
    title: String,
    case_name: String,
    is_new: bool,
    foil: bool,
    shards_gained: i32,
    nonce: i32,
    quantity: i32,
    rarities: serde_json::Value,
}

/// `#?<digits>`: a photo number search.
fn photo_number(q: &str) -> Option<String> {
    let digits = q.strip_prefix('#').unwrap_or(q);
    (!digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit())).then(|| digits.to_string())
}

/// `searchHistory`: openings of a user, newest first by default; searchable by photo title / number / case name /
/// collection title (case-insensitive substring, `%` and `_` act as wildcards like with Prisma), filterable by novelty,
/// bundle and dates; 5 to 100 per page.
pub async fn search_history(p: &Platform, user_id: &str, query: &HistoryQuery) -> Result<HistoryPage> {
    let page_size = query.page_size.unwrap_or(10).clamp(5, 100);
    let page = query.page.unwrap_or(1).max(1);
    let q = query.q.as_deref().map(platform::text::js_trim).filter(|q| !q.is_empty()).map(str::to_string);
    let number: Option<i32> = match q.as_deref().and_then(photo_number) {
        // Number(digits) beyond an Int: Prisma refuses the query.
        Some(d) => Some(d.parse::<f64>().ok().filter(|n| *n <= f64::from(i32::MAX)).map(|n| n as i32).ok_or_else(|| Error::internal("photo number out of range"))?),
        None => None,
    };
    let from = r#" FROM "Opening" o JOIN "Photo" ph ON ph."id" = o."photoId" JOIN "Purchase" pu ON pu."id" = o."purchaseId"
                  JOIN "Case" c ON c."id" = o."caseId" JOIN "Series" s ON s."id" = c."seriesId" WHERE o."userId" = "#;
    let filters = |b: &mut QueryBuilder<'_, Postgres>| {
        b.push_bind(user_id.to_string());
        if query.only_new {
            b.push(r#" AND o."isNew" = true"#);
        }
        if query.bundle {
            b.push(r#" AND pu."quantity" > 1"#);
        }
        if let Some(from) = query.from {
            b.push(r#" AND o."createdAt" >= "#).push_bind(from);
        }
        if let Some(to) = query.to {
            b.push(r#" AND o."createdAt" <= "#).push_bind(to);
        }
        if let Some(q) = &q {
            b.push(r#" AND (ph."title" ILIKE '%' || "#).push_bind(q.clone()).push(" || '%'");
            if let Some(n) = number {
                b.push(r#" OR ph."number" = "#).push_bind(n);
            }
            b.push(r#" OR c."name" ILIKE '%' || "#).push_bind(q.clone()).push(" || '%'");
            b.push(r#" OR s."title" ILIKE '%' || "#).push_bind(q.clone()).push(" || '%')");
        }
    };
    let mut count = QueryBuilder::<Postgres>::new(format!("SELECT count(*){from}"));
    filters(&mut count);
    let total: i64 = count.build_query_scalar().fetch_one(&p.pool).await?;
    let order = if query.order.as_deref() == Some("asc") { "ASC" } else { "DESC" };
    let mut select = QueryBuilder::<Postgres>::new(format!(
        r#"SELECT o."id", o."createdAt", o."rarity", ph."number", {shown} AS "title", c."name" AS "caseName", o."isNew", o."foil", o."shardsGained", o."nonce",
                  pu."quantity", s."rarities"{from}"#,
        shown = platform::legal_hold::shown_title_sql("ph")
    ));
    filters(&mut select);
    // Prisma orders by createdAt only; the draws of one purchase share it, so their position breaks the tie.
    select.push(format!(r#" ORDER BY o."createdAt" {order}, o."purchaseId" {order}, o."index" {order} OFFSET "#)).push_bind((page - 1) * page_size);
    select.push(" LIMIT ").push_bind(page_size);
    let rows: Vec<HistoryRow> = select.build_query_as().fetch_all(&p.pool).await?;
    let mut openings = Vec::with_capacity(rows.len());
    for o in rows {
        let tiers = parse_tiers(&o.rarities)?;
        let t = tiers.iter().find(|t| t.key == o.rarity);
        openings.push(HistoryLine {
            rarity: TierRef { label: t.map(|t| t.label.clone()).unwrap_or_else(|| o.rarity.clone()), color: t.map(|t| t.color.clone()).unwrap_or_else(|| "#9aa5b1".into()) },
            id: o.id,
            at: o.created_at,
            photo: PhotoRef { number: o.number, title: o.title },
            case_name: o.case_name,
            is_new: o.is_new,
            foil: o.foil,
            shards_gained: o.shards_gained,
            nonce: o.nonce,
            bundle: o.quantity,
        });
    }
    Ok(HistoryPage { openings, total, page, page_size })
}

/// `getHistory(userId, limit = 50)`.
pub async fn get_history(p: &Platform, user_id: &str, limit: Option<i64>) -> Result<Vec<HistoryLine>> {
    Ok(search_history(p, user_id, &HistoryQuery { page_size: Some(limit.unwrap_or(50)), ..Default::default() }).await?.openings)
}

/// The sign-up username format: 3 to 20 letters, digits or `_`.
pub fn is_valid_username(s: &str) -> bool {
    (3..=20).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UsernameChange {
    pub username: String,
}

/// `changeUsername`: same format as at sign-up, unique.
pub async fn change_username(p: &Platform, user_id: &str, username: &str) -> Result<UsernameChange> {
    if !is_valid_username(username) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "3 to 20 characters: letters, digits or _"));
    }
    let updated = sqlx::query(r#"UPDATE "User" SET "username" = $2 WHERE "id" = $1"#).bind(user_id).bind(username).execute(&p.pool).await;
    match updated.map_err(Error::from) {
        Err(e) if e.is_unique_violation() => Err(Error::msg(ErrorCode::USERNAME_TAKEN, "This username is already taken.")),
        Err(e) => Err(e),
        // Prisma's update of a missing row is P2025: a 500.
        Ok(r) if r.rows_affected() == 0 => Err(Error::internal("user not found")),
        Ok(_) => Ok(UsernameChange { username: username.to_string() }),
    }
}

/// `changePassword`: an account with a password must give the current one (a Google-only account can add one). Every
/// session is revoked; the caller opens a fresh one.
pub async fn change_password(p: &Platform, user_id: &str, current: Option<&str>, password: &str) -> Result<()> {
    let user = user_row(p, user_id).await?;
    if let Some(hash) = &user.password_hash {
        if !verify_password(current.unwrap_or(""), Some(hash)).await {
            return Err(Error::msg(ErrorCode::INVALID_CREDENTIALS, "Incorrect current password."));
        }
    }
    assert_strong_password(password, &user.email)?;
    let hash = hash_password(password).await;
    let mut tx = p.pool.begin().await?;
    sqlx::query(r#"UPDATE "User" SET "passwordHash" = $2 WHERE "id" = $1"#).bind(user_id).bind(hash).execute(&mut *tx).await?;
    sqlx::query(r#"DELETE FROM "Session" WHERE "userId" = $1"#).bind(user_id).execute(&mut *tx).await?;
    sqlx::query(r#"DELETE FROM "ApiToken" WHERE "userId" = $1"#).bind(user_id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfExclusion {
    #[serde(with = "iso")]
    pub self_excluded_until: NaiveDateTime,
}

/// `selfExclude`: no purchase or craft for 7, 30, 90 or 180 days. It can be extended, never shortened, and cancels a
/// pending limit raise. The confirmation email is a courtesy: its failure does not undo the exclusion.
pub async fn self_exclude(p: &Platform, user_id: &str, days: i64) -> Result<SelfExclusion> {
    if !SELF_EXCLUSION_DAYS.contains(&days) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Choose one of the proposed durations."));
    }
    let (until_before, email, locale): (Option<NaiveDateTime>, String, String) =
        sqlx::query_as(r#"SELECT "selfExcludedUntil", "email", "locale" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    let until = p.now() + chrono::Duration::milliseconds(days * 86_400_000);
    if until_before.is_some_and(|b| b > until) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "You are already excluded for longer. An exclusion cannot be shortened."));
    }
    sqlx::query(r#"UPDATE "User" SET "selfExcludedUntil" = $2, "pendingWeeklySpendLimitCents" = NULL, "pendingLimitAt" = NULL WHERE "id" = $1"#)
        .bind(user_id)
        .bind(until)
        .execute(&p.pool)
        .await?;
    if let Err(e) = send_mail(p, mails::self_exclusion(p, &email, &until, platform::i18n::as_locale(Some(&locale)))).await {
        eprintln!("self-exclusion mail failed {e:?}");
    }
    Ok(SelfExclusion { self_excluded_until: until })
}

async fn touch(p: &Platform, user_id: &str, sql: &str, version: &str) -> Result<()> {
    let r = sqlx::query(sql).bind(user_id).bind(p.now()).bind(version).execute(&p.pool).await?;
    if r.rows_affected() == 0 {
        return Err(Error::internal("user not found"));
    }
    Ok(())
}

/// `waiveWithdrawal`: the express request for immediate delivery and waiver of the right of withdrawal (kept as proof).
pub async fn waive_withdrawal(p: &Platform, user_id: &str) -> Result<()> {
    touch(p, user_id, r#"UPDATE "User" SET "withdrawalWaivedAt" = $2 WHERE "id" = $1 AND $3::text IS NOT NULL"#, "").await
}

/// `acceptCurrentTerms`: re-consent to the version of the legal texts in force for the member's language.
pub async fn accept_current_terms(p: &Platform, user_id: &str) -> Result<()> {
    let locale: Option<String> = sqlx::query_scalar(r#"SELECT "locale" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&p.pool).await?;
    let locale = locale.ok_or_else(|| Error::internal("user not found"))?;
    touch(p, user_id, r#"UPDATE "User" SET "termsAcceptedAt" = $2, "termsVersion" = $3 WHERE "id" = $1"#, terms_version_for(&locale)).await
}

pub use crate::export::export_user_data;
