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
//! - Legal holds (`crate::legal`) override every period: each rule says which holds cover its rows (`held_by`), and
//!   [`with_holds`] adds the exclusion to every rule in one place.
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

/// One rule: `filter` is a condition on the row `t`, `$1` being the cutoff (now minus the period); `held_by` the condition
/// on the row `t` and an active legal hold `h` that keeps it (`heldBy`), required on every rule and applied by
/// [`with_holds`].
#[derive(Debug, Clone, Copy)]
pub struct Rule {
    pub table: &'static str,
    pub period: Period,
    pub filter: &'static str,
    pub held_by: fn() -> String,
    pub extra: Extra,
}

const fn rule(table: &'static str, period: Period, filter: &'static str, held_by: fn() -> String) -> Rule {
    Rule { table, period, filter, held_by, extra: Extra::None }
}

const HANDLED: &str = r#"t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1"#;

/// In order: messages go before their conversation (`RULES`).
pub const RULES: &[Rule] = &[
    rule("Session", Period::Session, r#"t."expiresAt" < $1"#, held_account),
    rule("ApiToken", Period::ApiToken, r#"t."expiresAt" < $1"#, held_account),
    rule("EmailToken", Period::EmailToken, r#"(t."expiresAt" < $1 OR t."usedAt" < $1)"#, held_account),
    rule("RateLimitHit", Period::RateLimitHit, r#"t."at" < $1"#, held_rate_limit),
    rule("EmailLog", Period::EmailLog, r#"t."createdAt" < $1"#, held_email_log),
    rule("ConnectionLog", Period::ConnectionLog, r#"t."createdAt" < $1"#, held_connection_log),
    rule("ServerSeed", Period::UnusedRevealedSeed, r#"t."revealedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "Opening" o WHERE o."serverSeedId" = t."id")"#, held_account),
    Rule { table: "KycSession", period: Period::KycSession, filter: r#"t."status" <> 'APPROVED' AND t."updatedAt" < $1"#, held_by: held_kyc, extra: Extra::Kyc },
    rule(
        "AccessRequest",
        Period::AccessRequest,
        r#"t."status" <> 'PENDING' AND t."userId" IS NULL AND COALESCE(t."reviewedAt", t."createdAt") < $1 AND (t."inviteExpiresAt" IS NULL OR t."inviteExpiresAt" < $1)"#,
        held_access_request),
    Rule {
        table: "Message",
        period: Period::Conversation,
        filter: r#"EXISTS (SELECT 1 FROM "Conversation" c WHERE c."id" = t."conversationId" AND c."lastMessageAt" < $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = c."id"))"#,
        held_by: held_message, extra: Extra::LockConversation,
    },
    rule("Conversation", Period::Conversation, r#"t."lastMessageAt" < $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = t."id")"#, held_conversation),
    rule("Report", Period::ResolvedReport, HANDLED, held_report),
    rule("SeriesReport", Period::ResolvedReport, HANDLED, held_series_report),
    rule("MessageReport", Period::ResolvedReport, r#"NOT t."reason" IN ('MINOR', 'THREAT') AND t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1"#, held_message_report),
    rule("MessageReport", Period::SeriousMessageReport, r#"t."reason" IN ('MINOR', 'THREAT') AND t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1"#, held_message_report),
    // DSA: complaints first, then the statements and notices they point to, none while a complaint is open.
    rule("Complaint", Period::ResolvedReport, HANDLED, held_complaint),
    rule("Statement", Period::ResolvedReport, r#"t."createdAt" < $1 AND NOT EXISTS (SELECT 1 FROM "Complaint" k WHERE k."statementId" = t."id" AND k."status" = 'OPEN')"#, held_statement),
    rule(
        "Notice",
        Period::ResolvedReport,
        r#"t."status" <> 'OPEN' AND COALESCE(t."resolvedAt", t."createdAt") < $1 AND NOT EXISTS (SELECT 1 FROM "Complaint" k WHERE k."noticeId" = t."id" AND k."status" = 'OPEN')"#,
        held_notice),
    rule(
        "Feedback",
        Period::ResolvedFeedback,
        r#"t."status" = 'RESOLVED' AND t."resolvedAt" < $1 AND NOT EXISTS (SELECT 1 FROM "BetaPoint" b WHERE b."reason" = 'FEEDBACK' AND b."sourceId" = t."id")"#,
        held_account),
    Rule {
        table: "FeatureRequestAttachment",
        period: Period::ClosedFeatureAttachment,
        filter: r#"EXISTS (SELECT 1 FROM "FeatureRequest" f WHERE f."id" = t."requestId" AND f."status" IN ('SHIPPED', 'REJECTED') AND f."statusChangedAt" < $1)"#,
        held_by: held_feature_attachment, extra: Extra::Attachment,
    },
    rule("SpendAlert", Period::SpendAlert, r#"t."createdAt" < $1"#, held_account),
    rule("BudgetRequest", Period::DecidedBudgetRequest, r#"t."status" <> 'PENDING' AND COALESCE(t."reviewedAt", t."createdAt") < $1"#, held_account),
    rule("ModerationLog", Period::ModerationLog, r#"t."createdAt" < $1"#, held_moderation_log),
];

/* ---------- Legal holds (`hold`, `heldBy`, `withHolds` in retention.ts) ---------- */

/// What an active hold `h` covers, given SQL expressions for the ids of the row: the same fragments as `hold` in Node, so
/// the SQL is identical (checked against `tests/retention_holds.json`, written by rust/tools/retention-holds-golden.ts).
pub mod hold {
    pub fn user(id: &str) -> String {
        format!(r#"(h."entityType" = 'USER' AND h."entityId" = {id})"#)
    }
    /// An address: held itself, or the account that has it.
    pub fn email(addr: &str) -> String {
        format!(
            r#"((h."entityType" = 'EMAIL' AND h."entityId" = lower({addr})) OR (h."entityType" = 'USER' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = h."entityId" AND lower(hu."email") = lower({addr}))))"#
        )
    }
    /// An account: held itself, or through its address.
    pub fn account(id: &str) -> String {
        format!(r#"({} OR (h."entityType" = 'EMAIL' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = {id} AND lower(hu."email") = h."entityId")))"#, user(id))
    }
    pub fn creator(creator_id: &str) -> String {
        format!(r#"EXISTS (SELECT 1 FROM "Creator" hc WHERE hc."id" = {creator_id} AND {})"#, account(r#"hc."userId""#))
    }
    pub fn series(id: &str) -> String {
        format!(r#"((h."entityType" = 'SERIES' AND h."entityId" = {id}) OR EXISTS (SELECT 1 FROM "Series" hs WHERE hs."id" = {id} AND {}))"#, creator(r#"hs."creatorId""#))
    }
    pub fn photo(id: &str) -> String {
        format!(r#"((h."entityType" = 'PHOTO' AND h."entityId" = {id}) OR EXISTS (SELECT 1 FROM "Photo" hp WHERE hp."id" = {id} AND {}))"#, series(r#"hp."seriesId""#))
    }
    pub fn conversation(id: &str) -> String {
        format!(
            r#"((h."entityType" = 'CONVERSATION' AND h."entityId" = {id}) OR EXISTS (SELECT 1 FROM "Conversation" hv WHERE hv."id" = {id} AND ({} OR {} OR (h."entityType" = 'MESSAGE' AND EXISTS (SELECT 1 FROM "Message" hm WHERE hm."conversationId" = hv."id" AND hm."id" = h."entityId")))))"#,
            account(r#"hv."userId""#),
            creator(r#"hv."creatorId""#)
        )
    }
    pub fn message(id: &str) -> String {
        format!(
            r#"((h."entityType" = 'MESSAGE' AND h."entityId" = {id}) OR EXISTS (SELECT 1 FROM "Message" hm2 WHERE hm2."id" = {id} AND ({} OR {})))"#,
            account(r#"hm2."senderId""#),
            conversation(r#"hm2."conversationId""#)
        )
    }
    /// A DSA or journal target: `kind` is "photo", "series", "user", "creator", "message" or "conversation" (any case).
    pub fn target(kind: &str, id: &str) -> String {
        format!(
            r#"((lower({kind}::text) = 'photo' AND {}) OR (lower({kind}::text) = 'series' AND {}) OR (lower({kind}::text) = 'user' AND {}) OR (lower({kind}::text) = 'creator' AND {}) OR (lower({kind}::text) = 'message' AND {}) OR (lower({kind}::text) = 'conversation' AND {}))"#,
            photo(id),
            series(id),
            account(id),
            creator(id),
            message(id),
            conversation(id)
        )
    }
    pub fn notice(n: &str) -> String {
        format!(r#"({} OR {} OR {})"#, target(&format!(r#"{n}."targetType""#), &format!(r#"{n}."targetId""#)), account(&format!(r#"{n}."notifierId""#)), email(&format!(r#"{n}."notifierEmail""#)))
    }
    pub fn statement(s: &str) -> String {
        format!(r#"({} OR {})"#, account(&format!(r#"{s}."userId""#)), target(&format!(r#"{s}."targetType""#), &format!(r#"{s}."targetId""#)))
    }
}

fn held_account() -> String {
    hold::account(r#"t."userId""#)
}
fn held_rate_limit() -> String {
    r#"((h."entityType" IN ('USER', 'EMAIL') AND strpos(lower(t."key"), lower(h."entityId")) > 0) OR (h."entityType" = 'USER' AND EXISTS (SELECT 1 FROM "User" hu WHERE hu."id" = h."entityId" AND strpos(lower(t."key"), lower(hu."email")) > 0)))"#.into()
}
fn held_email_log() -> String {
    hold::email(r#"t."to""#)
}
fn held_connection_log() -> String {
    format!(r#"({} OR (h."entityType" = 'CONNECTION_LOGS' AND h."entityId" = t."userId"))"#, hold::account(r#"t."userId""#))
}
fn held_kyc() -> String {
    hold::creator(r#"t."creatorId""#)
}
fn held_access_request() -> String {
    hold::email(r#"t."email""#)
}
fn held_message() -> String {
    hold::message(r#"t."id""#)
}
fn held_conversation() -> String {
    hold::conversation(r#"t."id""#)
}
fn held_report() -> String {
    format!(r#"({} OR {})"#, hold::photo(r#"t."photoId""#), hold::account(r#"t."reporterId""#))
}
fn held_series_report() -> String {
    format!(r#"({} OR {})"#, hold::series(r#"t."seriesId""#), hold::account(r#"t."reporterId""#))
}
fn held_message_report() -> String {
    format!(
        r#"({} OR {} OR {} OR (t."messageId" IS NOT NULL AND {}))"#,
        hold::conversation(r#"t."conversationId""#),
        hold::account(r#"t."reporterId""#),
        hold::account(r#"t."reportedUserId""#),
        hold::message(r#"t."messageId""#)
    )
}
fn held_complaint() -> String {
    format!(
        r#"(EXISTS (SELECT 1 FROM "Statement" hst WHERE hst."id" = t."statementId" AND {}) OR EXISTS (SELECT 1 FROM "Notice" hn WHERE hn."id" = t."noticeId" AND {}))"#,
        hold::statement("hst"),
        hold::notice("hn")
    )
}
fn held_statement() -> String {
    hold::statement("t")
}
fn held_notice() -> String {
    hold::notice("t")
}
fn held_feature_attachment() -> String {
    format!(r#"EXISTS (SELECT 1 FROM "FeatureRequest" hf WHERE hf."id" = t."requestId" AND {})"#, hold::account(r#"hf."userId""#))
}
fn held_moderation_log() -> String {
    format!(
        r#"({} OR (t."targetType" = 'notice' AND EXISTS (SELECT 1 FROM "Notice" hn WHERE hn."id" = t."targetId" AND {})))"#,
        hold::target(r#"t."targetType""#, r#"t."targetId""#),
        hold::notice("hn")
    )
}

/// `withHolds`: the rule's condition, plus: no active legal hold covers the row. Every rule goes through it.
pub fn with_holds(rule: &Rule) -> String {
    format!(r#"{} AND NOT EXISTS (SELECT 1 FROM "LegalHold" h WHERE h."endedAt" IS NULL AND {})"#, rule.filter, (rule.held_by)())
}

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
    let (table, filter) = (rule.table, with_holds(rule));
    let (join, lock) = if rule.extra == Extra::LockConversation { (r#" JOIN "Conversation" c ON c."id" = t."conversationId""#, ", c") } else { ("", "") };
    let pick = format!(r#"SELECT t."id" FROM "{table}" t{join} WHERE {filter} LIMIT {batch} FOR UPDATE OF t{lock} SKIP LOCKED"#);
    format!(r#"DELETE FROM "{table}" t WHERE {filter} AND t."id" IN ({pick})"#)
}

fn cutoff_of(now: NaiveDateTime, period: Period) -> NaiveDateTime {
    now - chrono::Duration::days(period.days())
}

/// Identity checks: erased at the provider one by one, the row deleted only after a confirmed erasure.
async fn purge_kyc(p: &Platform, rule: &Rule, cutoff: NaiveDateTime, batch: i64) -> Result<(i64, i64)> {
    let (table, filter) = (rule.table, with_holds(rule));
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
    // Legal holds are applied here, once for every rule: a held row is never deleted, nor counted by a dry run.
    let (table, filter) = (rule.table, with_holds(rule));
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
