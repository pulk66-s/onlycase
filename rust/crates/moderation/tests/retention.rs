//! # Feature: the retention purge
//!
//! Every day, the rows kept past their retention period (`platform::retention::Period`, docs/RETENTION.md) are deleted,
//! table by table, in batches; what is still in use (a seed behind an opening, a reported conversation, a feedback that
//! earned beta points, an open report, an access request turned into an account…) is spared, and invoices, purchases,
//! openings, the shard ledger and accounts are never touched. A real run that deleted something journals RETENTION_PURGE
//! with the counts. With the `retentionPurge` flag off, the daily run only counts.
//!
//! ## What is tested
//! `moderation::retention::{RULES, PROTECTED_TABLES, purge_expired_data, run_daily_retention, summarize}` — the tests of
//! `src/server/retention.test.ts`.
//!
//! ## How
//! The moderation fixtures (demo collection, an admin, three fans), plus two rows per rule written in SQL: one a day past its
//! period, one a day short of it. Files go to a temporary STORAGE_DIR, to see the purged attachment deleted.

mod common;

use std::collections::BTreeMap;

use common::{count, set, setup_with, Ctx};
use moderation::retention::{batch_delete, purge_expired_data, run_daily_retention, summarize, with_holds, PurgeResult, BATCH, PROTECTED_TABLES, RULES};
use platform::retention::Period;
use platform::{Flag, Settings};

const EXPECTED: &[(&str, i64)] = &[
    ("Session", 1),
    ("ApiToken", 1),
    ("EmailToken", 2),
    ("TwoFactorChallenge", 1),
    ("RateLimitHit", 1),
    ("StorageUpload", 1),
    ("EmailLog", 1),
    ("ConnectionLog", 1),
    ("ServerSeed", 1),
    ("KycSession", 1),
    ("AgeCheckSession", 1),
    ("AccessRequest", 1),
    ("Message", 2),
    ("Conversation", 1),
    ("Report", 1),
    ("SeriesReport", 1),
    ("MessageReport", 2),
    ("Complaint", 1),
    ("Statement", 1),
    ("Notice", 1),
    ("Feedback", 1),
    ("FeatureRequestAttachment", 1),
    ("SpendAlert", 1),
    ("BudgetRequest", 1),
    ("CombatGame", 2),
    ("ClientError", 1),
    ("RetainedIdentity", 1),
    ("ModerationLog", 1),
];

fn total() -> i64 {
    EXPECTED.iter().map(|(_, n)| n).sum()
}

/// A day past the period, and a day short of it, as SQL.
fn old(p: Period) -> String {
    format!("now() - interval '{} days'", p.days() + 1)
}
fn fresh(p: Period) -> String {
    format!("now() - interval '{} days'", p.days() - 1)
}

async fn with_storage() -> (Ctx, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("oc-retention-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(dir.join("attachments")).unwrap();
    let ctx = setup_with(Settings::development().with("STORAGE_DIR", dir.to_str().unwrap())).await;
    (ctx, dir)
}

/// The rows of `seedRows()` in the TypeScript test; returns the attachment keys (purged, kept, kept).
async fn seed_rows(ctx: &Ctx, dir: &std::path::Path) -> Vec<String> {
    let pool = ctx.pool();
    let (user, other, admin) = (ctx.fans[0].clone(), ctx.fans[1].clone(), ctx.admin.clone());
    let (creator, creator_user, series, case, photo, photo2) =
        (&ctx.demo.creator_id, &ctx.demo.creator_user_id, &ctx.demo.series_id, &ctx.demo.case_id, &ctx.photo, &ctx.other_photo);
    let mut n = 0;
    let mut id = || {
        n += 1;
        format!("r{n}")
    };

    for at in [old(Period::Session), fresh(Period::Session), "now() + interval '1 day'".into()] {
        set(pool, &format!(r#"INSERT INTO "Session" ("id", "tokenHash", "userId", "expiresAt") VALUES ('{}', '{}', '{user}', {at})"#, id(), id())).await;
    }
    for at in [old(Period::ApiToken), fresh(Period::ApiToken)] {
        set(pool, &format!(r#"INSERT INTO "ApiToken" ("id", "userId", "name", "tokenHash", "scopes", "expiresAt") VALUES ('{}', '{user}', 't', '{}', ARRAY['read'], {at})"#, id(), id())).await;
    }
    let tomorrow = "now() + interval '1 day'".to_string();
    for (purpose, expires, used) in [
        ("VERIFY_EMAIL", old(Period::EmailToken), "NULL".to_string()),
        ("RESET_PASSWORD", tomorrow.clone(), old(Period::EmailToken)),
        ("RESET_PASSWORD", fresh(Period::EmailToken), "NULL".to_string()),
    ] {
        set(pool, &format!(r#"INSERT INTO "EmailToken" ("id", "userId", "purpose", "tokenHash", "expiresAt", "usedAt") VALUES ('{}', '{user}', '{purpose}', '{}', {expires}, {used})"#, id(), id())).await;
    }
    // Sign-ins waiting for their two-factor code: expired 2 days ago (purged), just expired and still live (kept).
    for at in [old(Period::TwoFactorChallenge), fresh(Period::TwoFactorChallenge), "now() + interval '10 minutes'".into()] {
        set(pool, &format!(r#"INSERT INTO "TwoFactorChallenge" ("id", "tokenHash", "userId", "method", "expiresAt") VALUES ('{}', '{}', '{user}', 'password', {at})"#, id(), id())).await;
    }
    for at in [old(Period::RateLimitHit), fresh(Period::RateLimitHit)] {
        set(pool, &format!(r#"INSERT INTO "RateLimitHit" ("key", "at") VALUES ('report:{user}', {at})"#)).await;
    }
    for at in [old(Period::StorageUpload), fresh(Period::StorageUpload)] {
        set(pool, &format!(r#"INSERT INTO "StorageUpload" ("id", "userId", "kind", "bytes", "createdAt") VALUES ('{}', '{user}', 'photo', 1000, {at})"#, id())).await;
    }
    for at in [old(Period::EmailLog), fresh(Period::EmailLog)] {
        set(pool, &format!(r#"INSERT INTO "EmailLog" ("id", "to", "kind", "subject", "status", "createdAt") VALUES ('{}', 'm@test.local', 'VERIFY', 's', 'SENT', {at})"#, id())).await;
    }
    for at in [old(Period::ConnectionLog), fresh(Period::ConnectionLog)] {
        set(pool, &format!(r#"INSERT INTO "ConnectionLog" ("id", "userId", "ip", "method", "success", "createdAt") VALUES ('{}', '{user}', '203.0.113.7', 'password', true, {at})"#, id())).await;
    }
    for at in [old(Period::SpendAlert), fresh(Period::SpendAlert)] {
        set(pool, &format!(r#"INSERT INTO "SpendAlert" ("id", "userId", "level", "createdAt") VALUES ('{}', '{user}', '80', {at})"#, id())).await;
    }
    for at in [old(Period::ModerationLog), fresh(Period::ModerationLog)] {
        set(pool, &format!(r#"INSERT INTO "ModerationLog" ("id", "action", "targetType", "targetId", "targetLabel", "createdAt") VALUES ('{}', 'HIDE_PHOTO', 'photo', '{photo}', 'p', {at})"#, id())).await;
    }

    // Seeds: one used by an opening (kept however old), one revealed without any opening (purged), one revealed recently.
    let (seed_old, seed_used) = (old(Period::UnusedRevealedSeed), fresh(Period::UnusedRevealedSeed));
    for (sid, at) in [("seed-used", &seed_old), ("seed-unused", &seed_old), ("seed-recent", &seed_used)] {
        set(pool, &format!(r#"INSERT INTO "ServerSeed" ("id", "userId", "seed", "hash", "revealedAt") VALUES ('{sid}', '{user}', 's', 'h-{sid}', {at})"#)).await;
    }
    let long_ago = old(Period::ModerationLog);
    set(pool, &format!(r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status", "createdAt") VALUES ('pu', '{user}', '{case}', 1, 299, 'mock', 'pu-key-123', 'FULFILLED', {long_ago})"#)).await;
    set(
        pool,
        &format!(
            r#"INSERT INTO "Opening" ("id", "purchaseId", "index", "userId", "caseId", "serverSeedId", "clientSeed", "nonce", "rarity", "photoId", "isNew", "shardsGained", "pityLegendaryBefore", "pityRareBefore", "createdAt")
               VALUES ('op', 'pu', 0, '{user}', '{case}', 'seed-used', 'c', 0, 'COMMON', '{photo}', true, 0, 0, 0, {long_ago})"#
        ),
    )
    .await;

    for (status, at) in [("DECLINED", old(Period::KycSession)), ("EXPIRED", fresh(Period::KycSession)), ("APPROVED", old(Period::KycSession)), ("PENDING", "now()".into())] {
        set(pool, &format!(r#"INSERT INTO "KycSession" ("id", "creatorId", "provider", "externalId", "url", "status", "updatedAt") VALUES ('{}', '{creator}', 'test', '{}', 'https://kyc.test', '{status}', {at})"#, id(), id())).await;
    }
    for (status, at) in [("DECLINED", old(Period::KycSession)), ("EXPIRED", fresh(Period::KycSession)), ("APPROVED", old(Period::KycSession)), ("PENDING", "now()".into())] {
        set(pool, &format!(r#"INSERT INTO "AgeCheckSession" ("id", "userId", "provider", "externalId", "url", "status", "updatedAt") VALUES ('{}', '{user}', 'test', '{}', 'https://age.test', '{status}', {at})"#, id(), id())).await;
    }

    let (ar_old, ar_fresh) = (old(Period::AccessRequest), fresh(Period::AccessRequest));
    for (email, status, reviewed, created, invite, account) in [
        ("rejected@x.fr", "REJECTED", ar_old.as_str(), "now()", "NULL", "NULL".to_string()),
        ("pending@x.fr", "PENDING", "NULL", ar_old.as_str(), "NULL", "NULL".to_string()),
        ("recent@x.fr", "REJECTED", ar_fresh.as_str(), "now()", "NULL", "NULL".to_string()),
        ("invited@x.fr", "APPROVED", ar_old.as_str(), "now()", tomorrow.as_str(), "NULL".to_string()),
        ("fan0@test.local", "APPROVED", ar_old.as_str(), "now()", "NULL", format!("'{user}'")),
    ] {
        set(
            pool,
            &format!(
                r#"INSERT INTO "AccessRequest" ("id", "email", "firstName", "lastName", "status", "reviewedAt", "createdAt", "inviteExpiresAt", "userId")
                   VALUES ('{}', '{email}', 'A', 'B', '{status}', {reviewed}, {created}, {invite}, {account})"#,
                id()
            ),
        )
        .await;
    }

    // Conversations: stale (purged with its 2 messages), stale but reported (kept), recent (kept).
    for (cid, member, at) in [("cv-stale", &user, old(Period::Conversation)), ("cv-reported", &other, old(Period::Conversation)), ("cv-recent", &admin, fresh(Period::Conversation))] {
        set(pool, &format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId", "lastMessageAt") VALUES ('{cid}', '{member}', '{creator}', {at})"#)).await;
    }
    for (cid, sender) in [("cv-stale", &user), ("cv-stale", &user), ("cv-reported", &other), ("cv-recent", &admin)] {
        set(pool, &format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('{}', '{cid}', '{sender}', 'hi')"#, id())).await;
    }
    let report_old = old(Period::ResolvedReport);
    set(pool, &format!(r#"INSERT INTO "MessageReport" ("id", "reporterId", "reportedUserId", "conversationId", "reason") VALUES ('{}', '{other}', '{creator_user}', 'cv-reported', 'SPAM')"#, id())).await;
    set(
        pool,
        &format!(
            r#"INSERT INTO "MessageReport" ("id", "reporterId", "reportedUserId", "conversationId", "reason", "status", "resolvedAt") VALUES ('{}', '{admin}', '{creator_user}', 'cv-recent', 'SPAM', 'DISMISSED', {report_old})"#,
            id()
        ),
    )
    .await;
    // About a threat or a minor: evidence kept 5 years, not 1.
    for (reporter, reason, at) in [(&user, "THREAT", report_old.clone()), (&other, "MINOR", old(Period::SeriousMessageReport))] {
        set(
            pool,
            &format!(
                r#"INSERT INTO "MessageReport" ("id", "reporterId", "reportedUserId", "conversationId", "reason", "status", "resolvedAt") VALUES ('{}', '{reporter}', '{creator_user}', 'cv-recent', '{reason}', 'ACTIONED', {at})"#,
                id()
            ),
        )
        .await;
    }

    for (reporter, ph, status, resolved, created) in [
        (&user, photo, "DISMISSED", report_old.clone(), "now()".to_string()),
        (&other, photo, "OPEN", "NULL".to_string(), report_old.clone()),
        (&user, photo2, "ACTIONED", fresh(Period::ResolvedReport), "now()".to_string()),
    ] {
        set(pool, &format!(r#"INSERT INTO "Report" ("id", "reporterId", "photoId", "reason", "status", "resolvedAt", "createdAt") VALUES ('{}', '{reporter}', '{ph}', 'OTHER', '{status}', {resolved}, {created})"#, id())).await;
    }
    set(pool, &format!(r#"INSERT INTO "SeriesReport" ("id", "reporterId", "seriesId", "reason", "status", "resolvedAt") VALUES ('{}', '{user}', '{series}', 'OTHER', 'ACTIONED', {report_old})"#, id())).await;

    let fb_old = old(Period::ResolvedFeedback);
    set(pool, &format!(r#"INSERT INTO "Feedback" ("id", "userId", "kind", "message", "status", "resolvedAt") VALUES ('fb-rated', '{user}', 'BUG', 'rated', 'RESOLVED', {fb_old})"#)).await;
    set(pool, &format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('bp', '{user}', 'FEEDBACK', 'fb-rated', 5)"#)).await;
    set(pool, &format!(r#"INSERT INTO "Feedback" ("id", "userId", "kind", "message", "status", "resolvedAt") VALUES ('fb-old', '{user}', 'BUG', 'old', 'RESOLVED', {fb_old})"#)).await;
    set(pool, &format!(r#"INSERT INTO "Feedback" ("id", "userId", "kind", "message", "createdAt") VALUES ('fb-open', '{user}', 'IDEA', 'open', {fb_old})"#)).await;

    let mut keys = Vec::new();
    for (i, (status, at)) in [("SHIPPED", old(Period::ClosedFeatureAttachment)), ("REJECTED", fresh(Period::ClosedFeatureAttachment)), ("IN_PROGRESS", old(Period::ClosedFeatureAttachment))].iter().enumerate() {
        let key = format!("attachments/{:032x}.zip", i + 1);
        std::fs::write(dir.join(&key), b"PK\x05\x06").unwrap();
        set(pool, &format!(r#"INSERT INTO "FeatureRequest" ("id", "userId", "title", "description", "status", "statusChangedAt") VALUES ('fr{i}', '{user}', '{status}', 'd', '{status}', {at})"#)).await;
        set(pool, &format!(r#"INSERT INTO "FeatureRequestAttachment" ("id", "requestId", "name", "storageKey", "size") VALUES ('fa{i}', 'fr{i}', 'a.zip', '{key}', 4)"#)).await;
        keys.push(key);
    }

    // DSA: a decided notice past its period goes, an open one stays; a statement past its period goes unless a complaint
    // about it is open; a decided complaint past its period goes.
    let (dsa_old, dsa_fresh) = (old(Period::ResolvedReport), fresh(Period::ResolvedReport));
    for (nid, status, resolved, created) in [("n1", "DECIDED", dsa_old.clone(), "now()".to_string()), ("n2", "DECIDED", dsa_fresh.clone(), "now()".to_string()), ("n3", "OPEN", "NULL".to_string(), dsa_old.clone())] {
        let decision = if status == "DECIDED" { "'NO_ACTION'" } else { "NULL" };
        set(
            pool,
            &format!(
                r#"INSERT INTO "Notice" ("id", "targetType", "targetId", "targetLabel", "location", "reason", "explanation", "status", "decision", "resolvedAt", "createdAt")
                   VALUES ('{nid}', 'PHOTO', '{photo}', 'p', 'x', 'PRIVACY', 'e', '{status}', {decision}, {resolved}, {created})"#
            ),
        )
        .await;
    }
    for (sid, at) in [("st1", dsa_old.clone()), ("st2", dsa_fresh.clone()), ("st3", dsa_old.clone()), ("st4", dsa_fresh.clone()), ("st5", dsa_fresh.clone())] {
        set(
            pool,
            &format!(
                r#"INSERT INTO "Statement" ("id", "userId", "decision", "targetType", "targetId", "targetLabel", "ground", "clause", "facts", "appealTokenHash", "createdAt")
                   VALUES ('{sid}', '{user}', 'REMOVED', 'photo', '{photo}', 'p', 'TERMS', 'c', 'f', 'h-{sid}', {at})"#
            ),
        )
        .await;
    }
    // One complaint per statement: an open one keeps an old statement; decided ones go after their own period.
    for (kid, sid, status, resolved, created) in [
        ("k1", "st3", "OPEN", "NULL".to_string(), dsa_old.clone()),
        ("k2", "st4", "UPHELD", dsa_old.clone(), "now()".to_string()),
        ("k3", "st5", "UPHELD", dsa_fresh.clone(), "now()".to_string()),
    ] {
        set(
            pool,
            &format!(r#"INSERT INTO "Complaint" ("id", "statementId", "body", "status", "resolvedAt", "createdAt") VALUES ('{kid}', '{sid}', 'b', '{status}', {resolved}, {created})"#),
        )
        .await;
    }

    let budget_old = old(Period::DecidedBudgetRequest);
    set(pool, &format!(r#"INSERT INTO "BudgetRequest" ("id", "userId", "amountCents", "justification", "status", "reviewedAt") VALUES ('b1', '{user}', 100, 'j', 'APPROVED', {budget_old})"#)).await;
    set(pool, &format!(r#"INSERT INTO "BudgetRequest" ("id", "userId", "amountCents", "justification", "createdAt") VALUES ('b2', '{user}', 100, 'j', {budget_old})"#)).await;

    let (game_old, game_fresh) = (old(Period::FinishedCombatGame), fresh(Period::FinishedCombatGame));
    for (id, status, finished, created) in [("cg1", "WON", game_old.clone(), "now()".to_string()), ("cg2", "LOST", game_fresh, "now()".to_string()), ("cg3", "ACTIVE", "NULL".to_string(), game_old)] {
        set(pool, &format!(r#"INSERT INTO "CombatGame" ("id", "userId", "trainerLevel", "rulesVersion", "seedHash", "decks", "status", "finishedAt", "createdAt", "updatedAt") VALUES ('{id}', '{user}', 1, 'combat-v1', 'h', '{{}}', '{status}', {finished}, {created}, now())"#)).await;
    }
    // Left in progress: idle past its period (deleted), and idle a day short of it (kept).
    for (id, updated) in [("cg4", old(Period::IdleCombatGame)), ("cg5", fresh(Period::IdleCombatGame))] {
        set(pool, &format!(r#"INSERT INTO "CombatGame" ("id", "userId", "trainerLevel", "rulesVersion", "seedHash", "decks", "updatedAt") VALUES ('{id}', '{user}', 1, 'combat-v1', 'h', '{{}}', {updated})"#)).await;
    }
    // Browser errors: last reported past their period (deleted), and a day short of it (kept).
    for (fp, at) in [("old", old(Period::ClientError)), ("fresh", fresh(Period::ClientError))] {
        set(pool, &format!(r#"INSERT INTO "ClientError" ("fingerprint", "day", "kind", "message", "frames", "path", "browser", "firstSeen", "lastSeen") VALUES ('{fp}', ({at})::date, 'error', 'TypeError: x', '{{}}', '/', 'Chrome 131', {at}, {at})"#)).await;
    }
    // Identity of closed accounts (flag retainDeletedIdentity): deleted past its period (purged), and a day short of it (kept).
    // Their (pseudonymised) accounts exist, so a hold on the account covers the row.
    for (id, at) in [("old", old(Period::RetainedIdentity)), ("fresh", fresh(Period::RetainedIdentity))] {
        set(pool, &format!(r#"INSERT INTO "User" ("id", "email", "username", "deletedAt") VALUES ('u-{id}', 'deleted-u-{id}@deleted.invalid', 'deleted-u-{id}', {at})"#)).await;
        set(pool, &format!(r#"INSERT INTO "RetainedIdentity" ("id", "userId", "deletedAt", "keyId", "ciphertext") VALUES ('ri-{id}', 'u-{id}', {at}, 'k', '\x00')"#)).await;
    }
    keys
}

/// Row count of every table.
async fn snapshot(ctx: &Ctx) -> BTreeMap<String, i64> {
    let tables: Vec<String> =
        sqlx::query_scalar(r#"SELECT tablename::text FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'"#).fetch_all(ctx.pool()).await.unwrap();
    let mut out = BTreeMap::new();
    for t in tables {
        let n = count(ctx.pool(), &format!(r#"SELECT count(*) FROM "{t}""#)).await;
        out.insert(t, n);
    }
    out
}

fn non_zero(r: &PurgeResult) -> Vec<(&'static str, i64)> {
    r.counts.iter().copied().filter(|(_, n)| *n > 0).collect()
}

/// No rule on invoices, purchases, openings, the shard ledger or accounts; every rule has a period.
#[test]
fn never_has_a_rule_on_protected_tables() {
    for t in PROTECTED_TABLES {
        assert!(RULES.iter().all(|r| r.table != *t), "{t}");
    }
    assert_eq!(Period::ALL.len(), 23);
    assert_eq!(Period::RetainedIdentity.days(), 365);
    assert_eq!(Period::SeriousMessageReport.days(), Period::ModerationLog.days());
    assert_eq!(Period::ConnectionLog.days(), 365);
    assert_eq!(summarize(&[("Session", 3), ("EmailLog", 0), ("ModerationLog", 2)], &[]), "Session 3 · ModerationLog 2");
    assert_eq!(summarize(&[("Session", 0)], &[("KycSession", 1)]), "KycSession erasure failed 1");
    assert_eq!(summarize(&[("Session", 0)], &[]), "nothing");
    // Every statement carries the legal-hold exclusion (`withHolds`), in the DELETE and in the batch it picks.
    let session = with_holds(&RULES[0]);
    assert!(session.starts_with(r#"t."expiresAt" < $1 AND NOT EXISTS (SELECT 1 FROM "LegalHold" h WHERE h."endedAt" IS NULL AND "#));
    assert_eq!(
        batch_delete(&RULES[0], 10),
        format!(r#"DELETE FROM "Session" t WHERE {session} AND t."id" IN (SELECT t."id" FROM "Session" t WHERE {session} LIMIT 10 FOR UPDATE OF t SKIP LOCKED)"#)
    );
}

/// Each rule's hold exclusion is the very SQL of Node (`withHolds`, tests/retention_holds.json from
/// rust/tools/retention-holds-golden.ts), rule by rule and in the same order.
#[test]
fn the_legal_hold_exclusion_is_the_same_sql_as_node() {
    let golden: Vec<serde_json::Value> = serde_json::from_str(include_str!("retention_holds.json")).unwrap();
    assert_eq!(golden.len(), RULES.len());
    for (g, rule) in golden.iter().zip(RULES) {
        assert_eq!(g["table"], rule.table);
        assert_eq!(g["period"], rule.period.key());
        assert_eq!(g["where"].as_str().unwrap(), with_holds(rule), "{}", rule.table);
    }
}

/// A hold on every account, address and photo of the seeded rows: the purge deletes nothing, rule by rule (dry run and
/// real run), and once the holds end, everything past its period goes.
#[tokio::test]
async fn the_purge_deletes_nothing_held_rule_by_rule_until_the_holds_end() {
    let (ctx, dir) = with_storage().await;
    let keys = seed_rows(&ctx, &dir).await;
    for rule in RULES {
        assert!(EXPECTED.iter().any(|(t, n)| *t == rule.table && *n > 0), "{} has nothing to delete in seed_rows", rule.table);
    }
    let pool = ctx.pool();
    // Browser errors (ClientError) carry no personal data: no hold can name them (held_by FALSE), so they are left out here.
    set(pool, r#"DELETE FROM "ClientError""#).await;
    set(pool, r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason") SELECT 'hu' || "id", 'USER', "id", 'u', 'test' FROM "User""#).await;
    set(pool, r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason") SELECT 'he' || "id", 'EMAIL', lower("email"), 'e', 'test' FROM "AccessRequest""#).await;
    // The e-mail log of this fixture is addressed to no account here: its address is held as such.
    set(pool, r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason") SELECT DISTINCT 'hm' || lower("to"), 'EMAIL'::"HoldEntity", lower("to"), 'm', 'test' FROM "EmailLog""#).await;
    set(pool, r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason") SELECT 'hp' || "id", 'PHOTO', "id", 'p', 'test' FROM "Photo""#).await;
    let before = snapshot(&ctx).await;
    let dry = purge_expired_data(&ctx.p, true, BATCH).await.unwrap();
    let real = purge_expired_data(&ctx.p, false, 1).await.unwrap();
    for rule in RULES {
        assert_eq!(dry.count(rule.table), 0, "{}", rule.table);
        assert_eq!(real.count(rule.table), 0, "{}", rule.table);
    }
    assert_eq!(real.total, 0);
    assert_eq!(snapshot(&ctx).await, before);
    assert!(keys.iter().all(|k| dir.join(k).exists()));

    set(pool, r#"UPDATE "LegalHold" SET "endedAt" = now()"#).await;
    let after = purge_expired_data(&ctx.p, false, BATCH).await.unwrap();
    let expected: Vec<(&str, i64)> = EXPECTED.iter().copied().filter(|(t, _)| *t != "ClientError").collect();
    assert_eq!(non_zero(&after), expected);
}

/// A narrow hold keeps only what it covers: a conversation (and its messages), an address, an account's connection logs.
#[tokio::test]
async fn a_narrow_hold_keeps_only_what_it_covers() {
    let (ctx, dir) = with_storage().await;
    seed_rows(&ctx, &dir).await;
    let user = ctx.fans[0].clone();
    set(
        ctx.pool(),
        &format!(
            r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason") VALUES ('h1', 'CONVERSATION', 'cv-stale', 'c', 't'),
               ('h2', 'EMAIL', 'rejected@x.fr', 'e', 't'),
               ('h3', 'CONNECTION_LOGS', '{user}', 'l', 't')"#
        ),
    )
    .await;
    let r = purge_expired_data(&ctx.p, false, BATCH).await.unwrap();
    for (table, n) in EXPECTED {
        let want = if ["Message", "Conversation", "AccessRequest", "ConnectionLog"].contains(table) { 0 } else { *n };
        assert_eq!(r.count(table), want, "{table}");
    }
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Message" WHERE "conversationId" = 'cv-stale'"#).await, 2);
}

/// Dry run: the counts per table of the rows past their period; nothing deleted, no file removed, nothing journaled.
#[tokio::test]
async fn a_dry_run_counts_and_deletes_nothing() {
    let (ctx, dir) = with_storage().await;
    let keys = seed_rows(&ctx, &dir).await;
    let before = snapshot(&ctx).await;
    let r = purge_expired_data(&ctx.p, true, BATCH).await.unwrap();
    assert!(r.dry_run);
    assert_eq!(non_zero(&r), EXPECTED);
    assert_eq!(r.total, total());
    assert_eq!(snapshot(&ctx).await, before);
    assert!(keys.iter().all(|k| dir.join(k).exists()));
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = 'RETENTION_PURGE'"#).await, 0);
}

/// A real run deletes exactly the rows past their period (one row per statement here: the batches loop), spares the rest,
/// deletes the purged attachment's file, journals the counts, and a second run finds nothing.
#[tokio::test]
async fn a_real_run_deletes_only_what_is_past_its_period_and_is_idempotent() {
    let (ctx, dir) = with_storage().await;
    let keys = seed_rows(&ctx, &dir).await;
    let before = snapshot(&ctx).await;
    let r = purge_expired_data(&ctx.p, false, 1).await.unwrap();
    assert_eq!(non_zero(&r), EXPECTED);
    let after = snapshot(&ctx).await;
    for (table, n) in &before {
        let purged = EXPECTED.iter().find(|(t, _)| t == table).map(|(_, n)| *n).unwrap_or(0);
        let journal = i64::from(table == "ModerationLog");
        assert_eq!(after[table], n - purged + journal, "{table}");
    }
    for t in PROTECTED_TABLES {
        assert_eq!(after[*t], before[*t], "{t}");
    }
    let pool = ctx.pool();
    assert_eq!(count(pool, r#"SELECT count(*) FROM "ServerSeed" WHERE "id" IN ('seed-used', 'seed-recent')"#).await, 2);
    assert_eq!(count(pool, r#"SELECT count(*) FROM "TwoFactorChallenge""#).await, 2);
    assert_eq!(count(pool, r#"SELECT count(*) FROM "StorageUpload""#).await, 1);
    let kyc: Vec<String> = sqlx::query_scalar(r#"SELECT "status"::text FROM "KycSession" ORDER BY 1"#).fetch_all(pool).await.unwrap();
    assert_eq!(kyc, ["APPROVED", "EXPIRED", "PENDING"]);
    let age: Vec<String> = sqlx::query_scalar(r#"SELECT "status"::text FROM "AgeCheckSession" ORDER BY 1"#).fetch_all(pool).await.unwrap();
    assert_eq!(age, ["APPROVED", "EXPIRED", "PENDING"]);
    let requests: Vec<String> = sqlx::query_scalar(r#"SELECT "email" FROM "AccessRequest" ORDER BY 1"#).fetch_all(pool).await.unwrap();
    assert_eq!(requests, ["fan0@test.local", "invited@x.fr", "pending@x.fr", "recent@x.fr"]);
    let reports: Vec<String> = sqlx::query_scalar(r#"SELECT "reason"::text || ' ' || "status"::text FROM "MessageReport" ORDER BY 1"#).fetch_all(pool).await.unwrap();
    assert_eq!(reports, ["SPAM OPEN", "THREAT ACTIONED"]);
    let conversations: Vec<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Conversation" ORDER BY 1"#).fetch_all(pool).await.unwrap();
    assert_eq!(conversations, ["cv-recent", "cv-reported"]);
    let feedback: Vec<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Feedback" ORDER BY 1"#).fetch_all(pool).await.unwrap();
    assert_eq!(feedback, ["fb-open", "fb-rated"]);
    assert_eq!(keys.iter().map(|k| dir.join(k).exists()).collect::<Vec<_>>(), [false, true, true]);

    let (admin, target, label, note): (Option<String>, String, String, String) =
        sqlx::query_as(r#"SELECT "adminId", "targetType", "targetLabel", "note" FROM "ModerationLog" WHERE "action" = 'RETENTION_PURGE'"#).fetch_one(pool).await.unwrap();
    assert_eq!((admin, target.as_str(), label.as_str()), (None, "retention", "Retention purge"));
    assert!(note.starts_with(&format!("{} rows: Session 1 · ApiToken 1 · EmailToken 2", total())), "{note}");

    let again = purge_expired_data(&ctx.p, false, BATCH).await.unwrap();
    assert_eq!(again.total, 0);
    assert_eq!(snapshot(&ctx).await, after);
}

/// The daily job only counts while the flag is off; once it is on, it deletes.
#[tokio::test]
async fn the_daily_job_needs_the_flag_to_delete() {
    let (ctx, dir) = with_storage().await;
    seed_rows(&ctx, &dir).await;
    let before = snapshot(&ctx).await;
    let off = run_daily_retention(&ctx.p).await.unwrap();
    assert!(off.dry_run);
    assert_eq!(off.total, total());
    assert_eq!(snapshot(&ctx).await, before);

    ctx.p.flags.set(&ctx.admin, Flag::RetentionPurge, true, ctx.p.now()).await.unwrap();
    let on = run_daily_retention(&ctx.p).await.unwrap();
    assert!(!on.dry_run);
    assert_eq!(on.total, total());
    assert_eq!(on.count("ConnectionLog"), 1);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ConnectionLog""#).await, 1);
}

/// Connection logs stay a year, to the day.
#[tokio::test]
async fn connection_logs_are_kept_one_year() {
    let (ctx, _dir) = with_storage().await;
    for (i, days) in [364, 366, 800].iter().enumerate() {
        set(ctx.pool(), &format!(r#"INSERT INTO "ConnectionLog" ("id", "ip", "method", "success", "reason", "createdAt") VALUES ('c{i}', '203.0.113.7', 'google', false, 'ACCOUNT_BANNED', now() - interval '{days} days')"#)).await;
    }
    let r = purge_expired_data(&ctx.p, false, BATCH).await.unwrap();
    assert_eq!(r.count("ConnectionLog"), 2);
    let left: Vec<String> = sqlx::query_scalar(r#"SELECT "id" FROM "ConnectionLog""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(left, ["c0"]);
}

/// A stale conversation getting a message while the purge runs (its row locked by the writer) keeps the conversation and
/// all its messages: the batch skips locked rows, messages lock their conversation.
#[tokio::test]
async fn rows_another_transaction_is_changing_are_skipped() {
    let (ctx, _dir) = with_storage().await;
    let (pool, user, creator) = (ctx.pool(), ctx.fans[0].clone(), ctx.demo.creator_id.clone());
    set(pool, &format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId", "lastMessageAt") VALUES ('cv', '{user}', '{creator}', {})"#, old(Period::Conversation))).await;
    set(pool, &format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('m1', 'cv', '{user}', 'a'), ('m2', 'cv', '{user}', 'b')"#)).await;
    let mut reply = pool.begin().await.unwrap();
    sqlx::query(r#"UPDATE "Conversation" SET "lastMessageAt" = now() WHERE "id" = 'cv'"#).execute(&mut *reply).await.unwrap();
    sqlx::query(&format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('m3', 'cv', '{user}', 'new')"#)).execute(&mut *reply).await.unwrap();
    let r = purge_expired_data(&ctx.p, false, BATCH).await.unwrap();
    reply.commit().await.unwrap();
    assert_eq!((r.count("Message"), r.count("Conversation")), (0, 0));
    assert_eq!(count(pool, r#"SELECT count(*) FROM "Message" WHERE "conversationId" = 'cv'"#).await, 3);
    assert_eq!(purge_expired_data(&ctx.p, false, BATCH).await.unwrap().count("Conversation"), 0);
}

/// An identity or age check is deleted only once the provider erased it; a failed erasure keeps the row, is counted and
/// journaled, and is retried on the next run; a dry run never calls the provider.
#[tokio::test]
async fn identity_and_age_checks_go_only_after_the_provider_erased_them() {
    use axum::extract::{Path, State};
    use axum::http::StatusCode;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    struct Fake {
        failing: bool,
        calls: Vec<String>,
    }
    type Shared = Arc<Mutex<Fake>>;
    let fake: Shared = Arc::new(Mutex::new(Fake { failing: true, calls: Vec::new() }));
    let app = axum::Router::new()
        .route(
            "/v3/session/{id}/delete/",
            axum::routing::delete(|State(f): State<Shared>, Path(id): Path<String>| async move {
                let mut f = f.lock().unwrap();
                f.calls.push(id.clone());
                if f.failing && id.starts_with("fail") { StatusCode::INTERNAL_SERVER_ERROR } else { StatusCode::NO_CONTENT }
            }),
        )
        .with_state(fake.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let ctx = setup_with(
        Settings::development().with("DIDIT_API_KEY", "k").with("DIDIT_WORKFLOW_ID", "w").with("DIDIT_AGE_WORKFLOW_ID", "wa").with("DIDIT_WEBHOOK_SECRET", "s").with("DIDIT_API_URL", &url),
    )
    .await;
    let pool = ctx.pool();
    for ext in ["ok-1", "fail-1"] {
        set(
            pool,
            &format!(
                r#"INSERT INTO "KycSession" ("id", "creatorId", "provider", "externalId", "url", "status", "updatedAt") VALUES ('k-{ext}', '{}', 'didit', '{ext}', 'https://kyc.test', 'DECLINED', {})"#,
                ctx.demo.creator_id,
                old(Period::KycSession)
            ),
        )
        .await;
    }
    for ext in ["ok-2", "fail-2"] {
        set(
            pool,
            &format!(
                r#"INSERT INTO "AgeCheckSession" ("id", "userId", "provider", "externalId", "url", "status", "updatedAt") VALUES ('a-{ext}', '{}', 'didit', '{ext}', 'https://age.test', 'DECLINED', {})"#,
                ctx.fans[0],
                old(Period::KycSession)
            ),
        )
        .await;
    }
    let first = purge_expired_data(&ctx.p, false, BATCH).await.unwrap();
    assert_eq!((first.count("KycSession"), first.failures("KycSession")), (1, 1));
    assert_eq!((first.count("AgeCheckSession"), first.failures("AgeCheckSession")), (1, 1));
    let left: Vec<String> = sqlx::query_scalar(r#"SELECT "externalId" FROM "KycSession""#).fetch_all(pool).await.unwrap();
    assert_eq!(left, ["fail-1"]);
    let left: Vec<String> = sqlx::query_scalar(r#"SELECT "externalId" FROM "AgeCheckSession""#).fetch_all(pool).await.unwrap();
    assert_eq!(left, ["fail-2"]);
    let mut calls = fake.lock().unwrap().calls.clone();
    calls.sort();
    assert_eq!(calls, ["fail-1", "fail-2", "ok-1", "ok-2"]);
    let note: String = sqlx::query_scalar(r#"SELECT "note" FROM "ModerationLog" WHERE "action" = 'RETENTION_PURGE'"#).fetch_one(pool).await.unwrap();
    assert_eq!(note, "2 rows: KycSession 1 · AgeCheckSession 1 · KycSession erasure failed 1 · AgeCheckSession erasure failed 1");

    fake.lock().unwrap().failing = false;
    let second = purge_expired_data(&ctx.p, false, BATCH).await.unwrap();
    assert_eq!((second.count("KycSession"), second.failures("KycSession")), (1, 0));
    assert_eq!((second.count("AgeCheckSession"), second.failures("AgeCheckSession")), (1, 0));
    assert_eq!(count(pool, r#"SELECT count(*) FROM "KycSession""#).await, 0);
    assert_eq!(count(pool, r#"SELECT count(*) FROM "AgeCheckSession""#).await, 0);
    fake.lock().unwrap().calls.clear();
    purge_expired_data(&ctx.p, true, BATCH).await.unwrap();
    assert!(fake.lock().unwrap().calls.is_empty());
}
