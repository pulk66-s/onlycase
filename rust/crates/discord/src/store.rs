//! Everything the bot reads and writes in the OnlyCase database. Plain SQL on the tables Prisma owns (see the Discord
//! models of `prisma/schema.prisma`); the bot never writes to a table that is not its own.

use chrono::NaiveDateTime;
use platform::db::{is_unique_violation, new_id};
use platform::{Flag, Platform, Result};
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::flags_watch::FlagRow;
use crate::roles::{AccountState, RoleRules};

/* ---------- Persistent state ---------- */

pub async fn get_state<T: DeserializeOwned>(p: &Platform, key: &str) -> Result<Option<T>> {
    let v: Option<serde_json::Value> = sqlx::query_scalar(r#"SELECT "value" FROM "DiscordState" WHERE "key" = $1"#).bind(key).fetch_optional(&p.pool).await?;
    Ok(v.and_then(|v| serde_json::from_value(v).ok()))
}

pub async fn put_state<T: Serialize>(p: &Platform, key: &str, value: &T) -> Result<()> {
    let v = serde_json::to_value(value).expect("state serializes");
    sqlx::query(
        r#"INSERT INTO "DiscordState" ("key", "value", "updatedAt") VALUES ($1, $2, $3)
           ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = EXCLUDED."updatedAt""#,
    )
    .bind(key)
    .bind(v)
    .bind(p.clock.now())
    .execute(&p.pool)
    .await?;
    Ok(())
}

/* ---------- Accounts and links ---------- */

/// The flags that change the roles.
pub async fn role_rules(p: &Platform) -> Result<RoleRules> {
    Ok(RoleRules { age_verification: p.flags.is_enabled(Flag::AgeVerification).await?, beta_levels: p.flags.is_enabled(Flag::BetaScore).await? })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Linked {
    pub user_id: String,
    pub username: String,
    pub discord_id: String,
    pub state: AccountState,
    pub banned_at: Option<NaiveDateTime>,
}

const LINKED_SELECT: &str = r#"
    SELECT u."id", u."username", l."discordId",
           u."emailVerifiedAt" IS NOT NULL, u."adultDeclaredAt" IS NOT NULL, u."ageVerifiedAt" IS NOT NULL,
           u."bannedAt", (u."deletedAt" IS NOT NULL OR u."takenDownAt" IS NOT NULL), u."role"::text = 'ADMIN',
           EXISTS (SELECT 1 FROM "Creator" c WHERE c."userId" = u."id" AND c."active" AND c."kycVerifiedAt" IS NOT NULL),
           COALESCE((SELECT SUM(b."points") FROM "BetaPoint" b WHERE b."userId" = u."id"), 0)::bigint
    FROM "DiscordLink" l JOIN "User" u ON u."id" = l."userId""#;

type LinkedRow = (String, String, String, bool, bool, bool, Option<NaiveDateTime>, bool, bool, bool, i64);

fn linked(r: LinkedRow) -> Linked {
    let (user_id, username, discord_id, email_verified, adult_declared, age_verified, banned_at, deleted, admin, verified_creator, beta_points) = r;
    Linked {
        user_id,
        username,
        discord_id,
        state: AccountState { email_verified, adult_declared, age_verified, banned: banned_at.is_some(), deleted, admin, verified_creator, beta_points },
        banned_at,
    }
}

pub async fn linked_by_discord(p: &Platform, discord_id: &str) -> Result<Option<Linked>> {
    let r: Option<LinkedRow> = sqlx::query_as(&format!(r#"{LINKED_SELECT} WHERE l."discordId" = $1"#)).bind(discord_id).fetch_optional(&p.pool).await?;
    Ok(r.map(linked))
}

pub async fn all_linked(p: &Platform) -> Result<Vec<Linked>> {
    let rows: Vec<LinkedRow> = sqlx::query_as(&format!(r#"{LINKED_SELECT} ORDER BY l."createdAt""#)).fetch_all(&p.pool).await?;
    Ok(rows.into_iter().map(linked).collect())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkOutcome {
    /// Linked (or the same link again). `replaced` is the Discord account this OnlyCase account was linked to before.
    Linked { replaced: Option<String> },
    /// This Discord account is already linked to another OnlyCase account: it must /delier first.
    DiscordTaken,
}

/// Links `user_id` to a Discord account. One Discord account per OnlyCase account and the other way round; linking an
/// OnlyCase account again moves it to the new Discord account (the member's own choice, made while signed in).
pub async fn link(p: &Platform, user_id: &str, discord_id: &str, discord_name: &str) -> Result<LinkOutcome> {
    let mut tx = p.pool.begin().await?;
    let owner: Option<String> = sqlx::query_scalar(r#"SELECT "userId" FROM "DiscordLink" WHERE "discordId" = $1 FOR UPDATE"#).bind(discord_id).fetch_optional(&mut *tx).await?;
    if owner.as_deref().is_some_and(|o| o != user_id) {
        return Ok(LinkOutcome::DiscordTaken);
    }
    let previous: Option<String> = sqlx::query_scalar(r#"SELECT "discordId" FROM "DiscordLink" WHERE "userId" = $1 FOR UPDATE"#).bind(user_id).fetch_optional(&mut *tx).await?;
    let res = sqlx::query(
        r#"INSERT INTO "DiscordLink" ("id", "userId", "discordId", "discordName", "createdAt") VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT ("userId") DO UPDATE SET "discordId" = EXCLUDED."discordId", "discordName" = EXCLUDED."discordName", "createdAt" = EXCLUDED."createdAt""#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(discord_id)
    .bind(discord_name)
    .bind(p.clock.now())
    .execute(&mut *tx)
    .await;
    if let Err(e) = res {
        let e = platform::Error::from(e);
        // Another request linked this Discord account in between.
        return if is_unique_violation(&e) { Ok(LinkOutcome::DiscordTaken) } else { Err(e) };
    }
    tx.commit().await?;
    Ok(LinkOutcome::Linked { replaced: previous.filter(|d| d != discord_id) })
}

/// Removes the link of a Discord account; `true` if there was one.
pub async fn unlink(p: &Platform, discord_id: &str) -> Result<bool> {
    Ok(sqlx::query(r#"DELETE FROM "DiscordLink" WHERE "discordId" = $1"#).bind(discord_id).execute(&p.pool).await?.rows_affected() > 0)
}

pub async fn count_links(p: &Platform) -> Result<i64> {
    Ok(sqlx::query_scalar(r#"SELECT COUNT(*) FROM "DiscordLink""#).fetch_one(&p.pool).await?)
}

/* ---------- Flags ---------- */

pub async fn flag_rows(p: &Platform) -> Result<Vec<FlagRow>> {
    let rows: Vec<(String, bool, NaiveDateTime)> = sqlx::query_as(r#"SELECT "key", "enabled", "updatedAt" FROM "FeatureFlag" ORDER BY "key""#).fetch_all(&p.pool).await?;
    Ok(rows.into_iter().map(|(key, enabled, at)| FlagRow { key, enabled, updated_ms: at.and_utc().timestamp_millis() }).collect())
}

/* ---------- Sanctions ---------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SanctionKind {
    Warn,
    Timeout,
    Kick,
    Ban,
    Unban,
}

impl SanctionKind {
    pub fn code(self) -> &'static str {
        match self {
            SanctionKind::Warn => "WARN",
            SanctionKind::Timeout => "TIMEOUT",
            SanctionKind::Kick => "KICK",
            SanctionKind::Ban => "BAN",
            SanctionKind::Unban => "UNBAN",
        }
    }

    pub fn label(code: &str, lang: crate::lang::Lang) -> &'static str {
        let (en, fr) = match code {
            "WARN" => ("Warning", "Avertissement"),
            "TIMEOUT" => ("Timeout", "Exclusion temporaire"),
            "KICK" => ("Kick", "Expulsion"),
            "BAN" => ("Ban", "Bannissement"),
            "UNBAN" => ("Unban", "Débannissement"),
            _ => ("Sanction", "Sanction"),
        };
        lang.pick(en, fr)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sanction {
    pub kind: String,
    pub moderator_id: Option<String>,
    pub reason: String,
    pub duration_minutes: Option<i32>,
    pub created_at: NaiveDateTime,
}

pub async fn add_sanction(p: &Platform, discord_id: &str, moderator_id: Option<&str>, kind: SanctionKind, reason: &str, duration_minutes: Option<i64>) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO "DiscordSanction" ("id", "discordId", "moderatorId", "kind", "reason", "durationMinutes", "createdAt") VALUES ($1, $2, $3, $4, $5, $6, $7)"#,
    )
    .bind(new_id())
    .bind(discord_id)
    .bind(moderator_id)
    .bind(kind.code())
    .bind(reason)
    .bind(duration_minutes.map(|m| m as i32))
    .bind(p.clock.now())
    .execute(&p.pool)
    .await?;
    Ok(())
}

/// The member's sanctions, newest first.
pub async fn sanctions(p: &Platform, discord_id: &str, limit: i64) -> Result<Vec<Sanction>> {
    type Row = (String, Option<String>, String, Option<i32>, NaiveDateTime);
    let rows: Vec<Row> = sqlx::query_as(
        r#"SELECT "kind", "moderatorId", "reason", "durationMinutes", "createdAt" FROM "DiscordSanction" WHERE "discordId" = $1 ORDER BY "createdAt" DESC LIMIT $2"#,
    )
    .bind(discord_id)
    .bind(limit)
    .fetch_all(&p.pool)
    .await?;
    Ok(rows.into_iter().map(|(kind, moderator_id, reason, duration_minutes, created_at)| Sanction { kind, moderator_id, reason, duration_minutes, created_at }).collect())
}

/// Has the bot already mirrored this OnlyCase ban (an automatic BAN recorded since the account was banned)?
pub async fn ban_mirrored(p: &Platform, discord_id: &str, banned_at: NaiveDateTime) -> Result<bool> {
    Ok(sqlx::query_scalar(
        r#"SELECT EXISTS (SELECT 1 FROM "DiscordSanction" WHERE "discordId" = $1 AND "kind" = 'BAN' AND "moderatorId" IS NULL AND "createdAt" >= $2)"#,
    )
    .bind(discord_id)
    .bind(banned_at)
    .fetch_one(&p.pool)
    .await?)
}

/* ---------- Tickets ---------- */

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ticket {
    pub id: String,
    pub thread_id: String,
    pub discord_id: String,
    pub category: String,
    pub subject: String,
    pub closed_at: Option<NaiveDateTime>,
}

pub async fn open_ticket(p: &Platform, thread_id: &str, discord_id: &str, category: &str, subject: &str) -> Result<()> {
    sqlx::query(r#"INSERT INTO "DiscordTicket" ("id", "threadId", "discordId", "category", "subject", "openedAt") VALUES ($1, $2, $3, $4, $5, $6)"#)
        .bind(new_id())
        .bind(thread_id)
        .bind(discord_id)
        .bind(category)
        .bind(subject)
        .bind(p.clock.now())
        .execute(&p.pool)
        .await?;
    Ok(())
}

pub async fn ticket_by_thread(p: &Platform, thread_id: &str) -> Result<Option<Ticket>> {
    let r: Option<(String, String, String, String, String, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "id", "threadId", "discordId", "category", "subject", "closedAt" FROM "DiscordTicket" WHERE "threadId" = $1"#)
            .bind(thread_id)
            .fetch_optional(&p.pool)
            .await?;
    Ok(r.map(|(id, thread_id, discord_id, category, subject, closed_at)| Ticket { id, thread_id, discord_id, category, subject, closed_at }))
}

/// Open tickets of a member (to refuse a flood of tickets).
pub async fn open_tickets_of(p: &Platform, discord_id: &str) -> Result<i64> {
    Ok(sqlx::query_scalar(r#"SELECT COUNT(*) FROM "DiscordTicket" WHERE "discordId" = $1 AND "closedAt" IS NULL"#).bind(discord_id).fetch_one(&p.pool).await?)
}

/// Closes a ticket; `false` if it was already closed.
pub async fn close_ticket(p: &Platform, thread_id: &str, closed_by: &str) -> Result<bool> {
    Ok(sqlx::query(r#"UPDATE "DiscordTicket" SET "closedAt" = $2, "closedBy" = $3 WHERE "threadId" = $1 AND "closedAt" IS NULL"#)
        .bind(thread_id)
        .bind(p.clock.now())
        .bind(closed_by)
        .execute(&p.pool)
        .await?
        .rows_affected()
        > 0)
}

/* ---------- Drafts ---------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DraftKind {
    Devlog,
    Announcement,
}

impl DraftKind {
    pub fn code(self) -> &'static str {
        match self {
            DraftKind::Devlog => "devlog",
            DraftKind::Announcement => "announcement",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Draft {
    pub id: String,
    pub kind: String,
    pub source_ref: String,
    pub title: String,
    pub body: String,
    pub status: String,
    pub staff_message_id: Option<String>,
}

type DraftRow = (String, String, String, String, String, String, Option<String>);

fn draft(r: DraftRow) -> Draft {
    let (id, kind, source_ref, title, body, status, staff_message_id) = r;
    Draft { id, kind, source_ref, title, body, status, staff_message_id }
}

const DRAFT_SELECT: &str = r#"SELECT "id", "kind", "sourceRef", "title", "body", "status", "staffMessageId" FROM "DiscordDraft""#;

/// Creates a draft once per source; `None` when that source already has one (a webhook delivered twice).
pub async fn create_draft(p: &Platform, kind: DraftKind, source_ref: &str, title: &str, body: &str) -> Result<Option<Draft>> {
    let r: Option<DraftRow> = sqlx::query_as(
        r#"INSERT INTO "DiscordDraft" ("id", "kind", "sourceRef", "title", "body", "status", "createdAt") VALUES ($1, $2, $3, $4, $5, 'PENDING', $6)
           ON CONFLICT ("sourceRef") DO NOTHING
           RETURNING "id", "kind", "sourceRef", "title", "body", "status", "staffMessageId""#,
    )
    .bind(new_id())
    .bind(kind.code())
    .bind(source_ref)
    .bind(title)
    .bind(body)
    .bind(p.clock.now())
    .fetch_optional(&p.pool)
    .await?;
    Ok(r.map(draft))
}

pub async fn get_draft(p: &Platform, id: &str) -> Result<Option<Draft>> {
    let r: Option<DraftRow> = sqlx::query_as(&format!(r#"{DRAFT_SELECT} WHERE "id" = $1"#)).bind(id).fetch_optional(&p.pool).await?;
    Ok(r.map(draft))
}

/// Pending drafts not shown in the staff channel yet (the bot was offline, or the staff channel is not set up yet).
pub async fn unposted_drafts(p: &Platform) -> Result<Vec<Draft>> {
    let rows: Vec<DraftRow> = sqlx::query_as(&format!(r#"{DRAFT_SELECT} WHERE "status" = 'PENDING' AND "staffMessageId" IS NULL ORDER BY "createdAt""#)).fetch_all(&p.pool).await?;
    Ok(rows.into_iter().map(draft).collect())
}

pub async fn count_pending_drafts(p: &Platform) -> Result<i64> {
    Ok(sqlx::query_scalar(r#"SELECT COUNT(*) FROM "DiscordDraft" WHERE "status" = 'PENDING'"#).fetch_one(&p.pool).await?)
}

pub async fn set_staff_message(p: &Platform, id: &str, message_id: &str) -> Result<()> {
    sqlx::query(r#"UPDATE "DiscordDraft" SET "staffMessageId" = $2 WHERE "id" = $1"#).bind(id).bind(message_id).execute(&p.pool).await?;
    Ok(())
}

/// Rewrites a pending draft; `false` if it was already published or ignored.
pub async fn edit_draft(p: &Platform, id: &str, title: &str, body: &str) -> Result<bool> {
    Ok(sqlx::query(r#"UPDATE "DiscordDraft" SET "title" = $2, "body" = $3 WHERE "id" = $1 AND "status" = 'PENDING'"#)
        .bind(id)
        .bind(title)
        .bind(body)
        .execute(&p.pool)
        .await?
        .rows_affected()
        > 0)
}

/// Takes the decision on a pending draft (`PUBLISHED` or `IGNORED`) and returns it, so that two moderators clicking at
/// the same time never publish it twice; `None` if it was already decided.
pub async fn decide_draft(p: &Platform, id: &str, status: &str, by: &str) -> Result<Option<Draft>> {
    debug_assert!(status == "PUBLISHED" || status == "IGNORED");
    let r: Option<DraftRow> = sqlx::query_as(
        r#"UPDATE "DiscordDraft" SET "status" = $2, "decidedBy" = $3, "decidedAt" = $4 WHERE "id" = $1 AND "status" = 'PENDING'
           RETURNING "id", "kind", "sourceRef", "title", "body", "status", "staffMessageId""#,
    )
    .bind(id)
    .bind(status)
    .bind(by)
    .bind(p.clock.now())
    .fetch_optional(&p.pool)
    .await?;
    Ok(r.map(draft))
}

/// Puts a draft back to pending after its publication failed on Discord.
pub async fn reopen_draft(p: &Platform, id: &str) -> Result<()> {
    sqlx::query(r#"UPDATE "DiscordDraft" SET "status" = 'PENDING', "decidedBy" = NULL, "decidedAt" = NULL WHERE "id" = $1"#).bind(id).execute(&p.pool).await?;
    Ok(())
}

pub async fn set_published_message(p: &Platform, id: &str, message_id: &str) -> Result<()> {
    sqlx::query(r#"UPDATE "DiscordDraft" SET "publishedMessageId" = $2 WHERE "id" = $1"#).bind(id).bind(message_id).execute(&p.pool).await?;
    Ok(())
}
