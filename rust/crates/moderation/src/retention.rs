//! Retention purge (`src/server/retention.ts`, docs/RETENTION.md): deletes, table by table, the rows kept longer than their
//! period (`platform::retention::Period`). Runs every day from the server's jobs, but only deletes with the `retentionPurge`
//! flag on; while it is off, the daily run is a dry run that logs what it would delete.
//!
//! - Batched: each statement deletes at most [`BATCH`] rows picked by primary key, then loops until a batch comes back short.
//!   Idempotent: a second run finds nothing more.
//! - Never touches invoices, purchases, openings (append-only trigger), the shard ledger or accounts; a row still in use is
//!   excluded by its rule (same SQL as Node).
//! - A real run that deleted something writes one RETENTION_PURGE entry in the moderation journal, with the counts.

use chrono::NaiveDateTime;
use platform::retention::Period;
use platform::{Flag, Platform, Result};
use sqlx::Row;

pub const BATCH: i64 = 1000;

/// Tables no rule may ever touch (`PROTECTED_TABLES`).
pub const PROTECTED_TABLES: &[&str] = &["Invoice", "InvoiceCounter", "Purchase", "Opening", "ShardTransaction", "User"];

/// What happens outside the database once rows are deleted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum After {
    None,
    /// Ask the KYC provider to erase the session (`eraseKycSessions`).
    EraseKyc,
    /// Delete the stored file (`deleteAttachment`).
    DeleteAttachment,
}

/// One rule: `filter` is a condition on the row `t`, `$1` being the cutoff (now minus the period).
#[derive(Debug, Clone, Copy)]
pub struct Rule {
    pub table: &'static str,
    pub period: Period,
    pub filter: &'static str,
    pub after: After,
}

const fn rule(table: &'static str, period: Period, filter: &'static str) -> Rule {
    Rule { table, period, filter, after: After::None }
}

/// In order: messages go before their conversation (`RULES`).
pub const RULES: &[Rule] = &[
    rule("Session", Period::Session, r#"t."expiresAt" < $1"#),
    rule("ApiToken", Period::ApiToken, r#"t."expiresAt" < $1"#),
    rule("EmailToken", Period::EmailToken, r#"(t."expiresAt" < $1 OR t."usedAt" < $1)"#),
    rule("RateLimitHit", Period::RateLimitHit, r#"t."at" < $1"#),
    rule("EmailLog", Period::EmailLog, r#"t."createdAt" < $1"#),
    rule("ConnectionLog", Period::ConnectionLog, r#"t."createdAt" < $1"#),
    rule("ServerSeed", Period::UnusedRevealedSeed, r#"t."revealedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "Opening" o WHERE o."serverSeedId" = t."id")"#),
    Rule { table: "KycSession", period: Period::KycSession, filter: r#"t."status" <> 'APPROVED' AND t."updatedAt" < $1"#, after: After::EraseKyc },
    rule(
        "AccessRequest",
        Period::AccessRequest,
        r#"t."userId" IS NULL AND COALESCE(t."reviewedAt", t."createdAt") < $1 AND (t."inviteExpiresAt" IS NULL OR t."inviteExpiresAt" < $1)"#,
    ),
    rule(
        "Message",
        Period::Conversation,
        r#"EXISTS (SELECT 1 FROM "Conversation" c WHERE c."id" = t."conversationId" AND c."lastMessageAt" < $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = c."id"))"#,
    ),
    rule("Conversation", Period::Conversation, r#"t."lastMessageAt" < $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = t."id")"#),
    rule("Report", Period::ResolvedReport, r#"t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1"#),
    rule("SeriesReport", Period::ResolvedReport, r#"t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1"#),
    rule("MessageReport", Period::ResolvedReport, r#"t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1"#),
    rule(
        "Feedback",
        Period::ResolvedFeedback,
        r#"t."status" = 'RESOLVED' AND t."resolvedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "BetaPoint" b WHERE b."reason" = 'FEEDBACK' AND b."sourceId" = t."id")"#,
    ),
    Rule {
        table: "FeatureRequestAttachment",
        period: Period::ClosedFeatureAttachment,
        filter: r#"EXISTS (SELECT 1 FROM "FeatureRequest" f WHERE f."id" = t."requestId" AND f."status" IN ('SHIPPED', 'REJECTED') AND f."statusChangedAt" < $1)"#,
        after: After::DeleteAttachment,
    },
    rule("SpendAlert", Period::SpendAlert, r#"t."createdAt" < $1"#),
    rule("BudgetRequest", Period::DecidedBudgetRequest, r#"t."status" <> 'PENDING' AND COALESCE(t."reviewedAt", t."createdAt") < $1"#),
    rule("ModerationLog", Period::ModerationLog, r#"t."createdAt" < $1"#),
];

/// Outcome of one pass: rows deleted (or, in a dry run, that would be) per table, in the order of [`RULES`].
#[derive(Debug, Clone, PartialEq)]
pub struct PurgeResult {
    pub dry_run: bool,
    pub counts: Vec<(&'static str, i64)>,
    pub total: i64,
}

impl PurgeResult {
    pub fn count(&self, table: &str) -> i64 {
        self.counts.iter().filter(|(t, _)| *t == table).map(|(_, n)| n).sum()
    }
}

/// `summarize`: "Session 3 · EmailLog 12" (tables with something to delete only), or "nothing".
pub fn summarize(counts: &[(&'static str, i64)]) -> String {
    let parts: Vec<String> = counts.iter().filter(|(_, n)| *n > 0).map(|(t, n)| format!("{t} {n}")).collect();
    if parts.is_empty() {
        "nothing".into()
    } else {
        parts.join(" · ")
    }
}

fn cutoff_of(now: NaiveDateTime, period: Period) -> NaiveDateTime {
    now - chrono::Duration::days(period.days())
}

async fn purge_rule(p: &Platform, rule: &Rule, cutoff: NaiveDateTime, dry_run: bool, batch: i64) -> Result<i64> {
    let (table, filter) = (rule.table, rule.filter);
    if dry_run {
        let n: i64 = sqlx::query_scalar(&format!(r#"SELECT count(*) FROM "{table}" t WHERE {filter}"#)).bind(cutoff).fetch_one(&p.pool).await?;
        return Ok(n);
    }
    let delete = format!(r#"DELETE FROM "{table}" WHERE "id" IN (SELECT t."id" FROM "{table}" t WHERE {filter} LIMIT {batch})"#);
    let mut total = 0;
    loop {
        let n = match rule.after {
            After::None => sqlx::query(&delete).bind(cutoff).execute(&p.pool).await?.rows_affected() as i64,
            After::EraseKyc => {
                let rows = sqlx::query(&format!(r#"{delete} RETURNING "provider", "externalId""#)).bind(cutoff).fetch_all(&p.pool).await?;
                let sessions: Vec<(String, String)> = rows.iter().map(|r| (r.get("provider"), r.get("externalId"))).collect();
                catalog::kyc::erase_kyc_sessions(p, &sessions).await;
                rows.len() as i64
            }
            After::DeleteAttachment => {
                let keys: Vec<String> = sqlx::query_scalar(&format!(r#"{delete} RETURNING "storageKey""#)).bind(cutoff).fetch_all(&p.pool).await?;
                for key in &keys {
                    catalog::storage::delete_attachment(p, key).await;
                }
                keys.len() as i64
            }
        };
        total += n;
        if n < batch {
            return Ok(total);
        }
    }
}

/// `purgeExpiredData`: one pass over every rule; `dry_run` counts without deleting.
pub async fn purge_expired_data(p: &Platform, dry_run: bool, batch: i64) -> Result<PurgeResult> {
    let now = p.now();
    let mut counts: Vec<(&'static str, i64)> = Vec::new();
    for rule in RULES {
        let n = purge_rule(p, rule, cutoff_of(now, rule.period), dry_run, batch).await?;
        match counts.iter_mut().find(|(t, _)| *t == rule.table) {
            Some(entry) => entry.1 += n,
            None => counts.push((rule.table, n)),
        }
    }
    let total = counts.iter().map(|(_, n)| n).sum();
    let summary = summarize(&counts);
    println!("[retention] {}: {summary}", if dry_run { "dry run, would delete" } else { "deleted" });
    if !dry_run && total > 0 {
        let mut conn = p.pool.acquire().await?;
        let day = now.format("%Y-%m-%d").to_string();
        platform::audit::log(&mut conn, None, "RETENTION_PURGE", "retention", &day, "Retention purge", Some(&format!("{total} rows: {summary}")), now).await?;
    }
    Ok(PurgeResult { dry_run, counts, total })
}

/// `runDailyRetention`: deletes with the `retentionPurge` flag on, otherwise only logs what it would delete.
pub async fn run_daily_retention(p: &Platform) -> Result<PurgeResult> {
    let on = p.flags.is_enabled(Flag::RetentionPurge).await?;
    purge_expired_data(p, !on, BATCH).await
}
