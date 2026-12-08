//! Retention purge (`src/server/retention.ts`, docs/RETENTION.md): deletes, table by table, the rows kept longer than their
//! period (`platform::retention::Period`). Runs every day from the server's jobs, but only deletes with the `retentionPurge`
//! flag on; while it is off, the daily run is a dry run that logs what it would delete.
//!
//! - Batched: each statement deletes at most [`BATCH`] rows picked by primary key, then loops until a batch comes back short.
//!   Idempotent: a second run finds nothing more.
//! - Safe against concurrent writes: the batch is picked `FOR UPDATE … SKIP LOCKED` and the DELETE repeats the rule; messages
//!   also lock their conversation, so a conversation getting a message or a report right now keeps its messages.
//! - Never touches invoices, purchases, openings (append-only trigger), the shard ledger or accounts; a row still in use is
//!   excluded by its rule (same SQL as Node).
//! - Identity checks: the row goes only once the provider confirmed the erasure; a failure keeps it for the next run.
//! - A real run that deleted something (or failed to) writes one RETENTION_PURGE entry in the moderation journal.

use chrono::NaiveDateTime;
use platform::retention::Period;
use platform::{Flag, Platform, Result};
use sqlx::Row;

pub const BATCH: i64 = 1000;

/// Tables no rule may ever touch (`PROTECTED_TABLES`).
pub const PROTECTED_TABLES: &[&str] = &["Invoice", "InvoiceCounter", "Purchase", "Opening", "ShardTransaction", "User"];

/// Message reports kept for the longer `seriousMessageReport` period (`SERIOUS_MESSAGE_REASONS`).
pub const SERIOUS_MESSAGE_REASONS: &[&str] = &["MINOR", "THREAT"];

/// What a rule does besides deleting the row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Extra {
    None,
    /// The conversation `c` is joined and locked with the row (messages).
    LockConversation,
    /// Erased at the identity provider first (`eraseKycSession`); the row goes only once that succeeded.
    Kyc,
    /// The stored file is deleted with the row (`deleteAttachment`).
    Attachment,
}

/// One rule: `filter` is a condition on the row `t`, `$1` being the cutoff (now minus the period).
#[derive(Debug, Clone, Copy)]
pub struct Rule {
    pub table: &'static str,
    pub period: Period,
    pub filter: &'static str,
    pub extra: Extra,
}

const fn rule(table: &'static str, period: Period, filter: &'static str) -> Rule {
    Rule { table, period, filter, extra: Extra::None }
}

const HANDLED: &str = r#"t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1"#;

/// In order: messages go before their conversation (`RULES`).
pub const RULES: &[Rule] = &[
    rule("Session", Period::Session, r#"t."expiresAt" < $1"#),
    rule("ApiToken", Period::ApiToken, r#"t."expiresAt" < $1"#),
    rule("EmailToken", Period::EmailToken, r#"(t."expiresAt" < $1 OR t."usedAt" < $1)"#),
    rule("TwoFactorChallenge", Period::TwoFactorChallenge, r#"t."expiresAt" < $1"#),
    rule("RateLimitHit", Period::RateLimitHit, r#"t."at" < $1"#),
    rule("StorageUpload", Period::StorageUpload, r#"t."createdAt" < $1"#),
    rule("EmailLog", Period::EmailLog, r#"t."createdAt" < $1"#),
    rule("ConnectionLog", Period::ConnectionLog, r#"t."createdAt" < $1"#),
    rule("ServerSeed", Period::UnusedRevealedSeed, r#"t."revealedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "Opening" o WHERE o."serverSeedId" = t."id")"#),
    Rule { table: "KycSession", period: Period::KycSession, filter: r#"t."status" <> 'APPROVED' AND t."updatedAt" < $1"#, extra: Extra::Kyc },
    rule(
        "AccessRequest",
        Period::AccessRequest,
        r#"t."status" <> 'PENDING' AND t."userId" IS NULL AND COALESCE(t."reviewedAt", t."createdAt") < $1 AND (t."inviteExpiresAt" IS NULL OR t."inviteExpiresAt" < $1)"#,
    ),
    Rule {
        table: "Message",
        period: Period::Conversation,
        filter: r#"EXISTS (SELECT 1 FROM "Conversation" c WHERE c."id" = t."conversationId" AND c."lastMessageAt" < $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = c."id"))"#,
        extra: Extra::LockConversation,
    },
    rule("Conversation", Period::Conversation, r#"t."lastMessageAt" < $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = t."id")"#),
    rule("Report", Period::ResolvedReport, HANDLED),
    rule("SeriesReport", Period::ResolvedReport, HANDLED),
    rule("MessageReport", Period::ResolvedReport, r#"NOT t."reason" IN ('MINOR', 'THREAT') AND t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1"#),
    rule("MessageReport", Period::SeriousMessageReport, r#"t."reason" IN ('MINOR', 'THREAT') AND t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1"#),
    // DSA: complaints first, then the statements and notices they point to, none while a complaint is open.
    rule("Complaint", Period::ResolvedReport, HANDLED),
    rule("Statement", Period::ResolvedReport, r#"t."createdAt" < $1 AND NOT EXISTS (SELECT 1 FROM "Complaint" k WHERE k."statementId" = t."id" AND k."status" = 'OPEN')"#),
    rule(
        "Notice",
        Period::ResolvedReport,
        r#"t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1 AND NOT EXISTS (SELECT 1 FROM "Complaint" k WHERE k."noticeId" = t."id" AND k."status" = 'OPEN')"#,
    ),
    rule(
        "Feedback",
        Period::ResolvedFeedback,
        r#"t."status" = 'RESOLVED' AND t."resolvedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "BetaPoint" b WHERE b."reason" = 'FEEDBACK' AND b."sourceId" = t."id")"#,
    ),
    Rule {
        table: "FeatureRequestAttachment",
        period: Period::ClosedFeatureAttachment,
        filter: r#"EXISTS (SELECT 1 FROM "FeatureRequest" f WHERE f."id" = t."requestId" AND f."status" IN ('SHIPPED', 'REJECTED') AND f."statusChangedAt" < $1)"#,
        extra: Extra::Attachment,
    },
    rule("SpendAlert", Period::SpendAlert, r#"t."createdAt" < $1"#),
    rule("BudgetRequest", Period::DecidedBudgetRequest, r#"t."status" <> 'PENDING' AND COALESCE(t."reviewedAt", t."createdAt") < $1"#),
    rule("CombatGame", Period::FinishedCombatGame, r#"t."status" <> 'ACTIVE' AND t."finishedAt" < $1"#),
    rule("CombatGame", Period::IdleCombatGame, r#"t."status" = 'ACTIVE' AND t."updatedAt" < $1"#),
    rule("ClientError", Period::ClientError, r#"t."lastSeen" < $1"#),
    // Identity of closed accounts (flag retainDeletedIdentity): purged at the end of its period whatever the flag says.
    rule("RetainedIdentity", Period::RetainedIdentity, r#"t."deletedAt" < $1"#),
    rule("ModerationLog", Period::ModerationLog, r#"t."createdAt" < $1"#),
];

/// Outcome of one pass: rows deleted (or, in a dry run, that would be) per table, in the order of [`RULES`], and the
/// provider erasures that failed (rows kept for the next run).
#[derive(Debug, Clone, PartialEq)]
pub struct PurgeResult {
    pub dry_run: bool,
    pub counts: Vec<(&'static str, i64)>,
    pub total: i64,
    pub failed: Vec<(&'static str, i64)>,
}

impl PurgeResult {
    pub fn count(&self, table: &str) -> i64 {
        self.counts.iter().filter(|(t, _)| *t == table).map(|(_, n)| n).sum()
    }
    pub fn failures(&self, table: &str) -> i64 {
        self.failed.iter().filter(|(t, _)| *t == table).map(|(_, n)| n).sum()
    }
}

/// `summarize`: "Session 3 · EmailLog 12" (tables with something to delete only), then the failures, or "nothing".
pub fn summarize(counts: &[(&'static str, i64)], failed: &[(&'static str, i64)]) -> String {
    let mut parts: Vec<String> = counts.iter().filter(|(_, n)| *n > 0).map(|(t, n)| format!("{t} {n}")).collect();
    parts.extend(failed.iter().filter(|(_, n)| *n > 0).map(|(t, n)| format!("{t} erasure failed {n}")));
    if parts.is_empty() {
        "nothing".into()
    } else {
        parts.join(" · ")
    }
}

/// `batchDelete`: the DELETE of one batch, picked and locked by the subquery (skipping rows locked elsewhere), the rule
/// checked again.
pub fn batch_delete(rule: &Rule, batch: i64) -> String {
    let (table, filter) = (rule.table, rule.filter);
    let (join, lock) = if rule.extra == Extra::LockConversation { (r#" JOIN "Conversation" c ON c."id" = t."conversationId""#, ", c") } else { ("", "") };
    let pick = format!(r#"SELECT t."id" FROM "{table}" t{join} WHERE {filter} LIMIT {batch} FOR UPDATE OF t{lock} SKIP LOCKED"#);
    format!(r#"DELETE FROM "{table}" t WHERE {filter} AND t."id" IN ({pick})"#)
}

fn cutoff_of(now: NaiveDateTime, period: Period) -> NaiveDateTime {
    now - chrono::Duration::days(period.days())
}

/// Identity checks: erased at the provider one by one, the row deleted only after a confirmed erasure.
async fn purge_kyc(p: &Platform, rule: &Rule, cutoff: NaiveDateTime, batch: i64) -> Result<(i64, i64)> {
    let (table, filter) = (rule.table, rule.filter);
    let (mut deleted, mut failed, mut after) = (0, 0, String::new());
    loop {
        let rows = sqlx::query(&format!(r#"SELECT t."id", t."provider", t."externalId" FROM "{table}" t WHERE {filter} AND t."id" > $2 ORDER BY t."id" LIMIT {batch}"#))
            .bind(cutoff)
            .bind(&after)
            .fetch_all(&p.pool)
            .await?;
        for r in &rows {
            let (id, name, external_id): (String, String, String) = (r.get("id"), r.get("provider"), r.get("externalId"));
            if catalog::kyc::erase_kyc_session(p, &name, &external_id).await {
                deleted += sqlx::query(&format!(r#"DELETE FROM "{table}" t WHERE {filter} AND t."id" = $2"#)).bind(cutoff).bind(&id).execute(&p.pool).await?.rows_affected() as i64;
            } else {
                failed += 1;
            }
        }
        if (rows.len() as i64) < batch {
            return Ok((deleted, failed));
        }
        after = rows.last().map(|r| r.get("id")).unwrap_or_default();
    }
}

async fn purge_rule(p: &Platform, rule: &Rule, cutoff: NaiveDateTime, dry_run: bool, batch: i64) -> Result<(i64, i64)> {
    let (table, filter) = (rule.table, rule.filter);
    if dry_run {
        let n: i64 = sqlx::query_scalar(&format!(r#"SELECT count(*) FROM "{table}" t WHERE {filter}"#)).bind(cutoff).fetch_one(&p.pool).await?;
        return Ok((n, 0));
    }
    if rule.extra == Extra::Kyc {
        return purge_kyc(p, rule, cutoff, batch).await;
    }
    let delete = batch_delete(rule, batch);
    let mut total = 0;
    loop {
        let n = if rule.extra == Extra::Attachment {
            let keys: Vec<String> = sqlx::query_scalar(&format!(r#"{delete} RETURNING t."storageKey""#)).bind(cutoff).fetch_all(&p.pool).await?;
            for key in &keys {
                catalog::storage::delete_attachment(p, key).await;
            }
            keys.len() as i64
        } else {
            sqlx::query(&delete).bind(cutoff).execute(&p.pool).await?.rows_affected() as i64
        };
        total += n;
        if n < batch {
            return Ok((total, 0));
        }
    }
}

fn add(list: &mut Vec<(&'static str, i64)>, table: &'static str, n: i64) {
    match list.iter_mut().find(|(t, _)| *t == table) {
        Some(entry) => entry.1 += n,
        None => list.push((table, n)),
    }
}

/// `purgeExpiredData`: one pass over every rule; `dry_run` counts without deleting (and without calling any provider).
pub async fn purge_expired_data(p: &Platform, dry_run: bool, batch: i64) -> Result<PurgeResult> {
    let now = p.now();
    let (mut counts, mut failed) = (Vec::new(), Vec::new());
    for rule in RULES {
        let (deleted, failures) = purge_rule(p, rule, cutoff_of(now, rule.period), dry_run, batch).await?;
        add(&mut counts, rule.table, deleted);
        if failures > 0 {
            add(&mut failed, rule.table, failures);
        }
    }
    let total = counts.iter().map(|(_, n)| n).sum();
    let summary = summarize(&counts, &failed);
    println!("[retention] {}: {summary}", if dry_run { "dry run, would delete" } else { "deleted" });
    if !dry_run && (total > 0 || !failed.is_empty()) {
        let mut conn = p.pool.acquire().await?;
        let day = now.format("%Y-%m-%d").to_string();
        platform::audit::log(&mut conn, None, "RETENTION_PURGE", "retention", &day, "Retention purge", Some(&format!("{total} rows: {summary}")), now).await?;
    }
    Ok(PurgeResult { dry_run, counts, total, failed })
}

/// `runDailyRetention`: deletes with the `retentionPurge` flag on, otherwise only logs what it would delete.
pub async fn run_daily_retention(p: &Platform) -> Result<PurgeResult> {
    let on = p.flags.is_enabled(Flag::RetentionPurge).await?;
    purge_expired_data(p, !on, BATCH).await
}
