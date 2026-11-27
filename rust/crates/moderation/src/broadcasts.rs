//! Emails written by the super admin to the members (`src/server/broadcasts.ts`): everyone, the creators, or a
//! hand-picked list. Only reachable addresses are mailed: verified, not banned, not deleted, and never the seeded demo
//! accounts (`@onlycase.local`). The broadcast and its recipients are recorded first, then the messages leave one by one
//! after the response ([`deliver_broadcast`]); a delivery cut by a restart is finished by [`resume_broadcasts`], without
//! sending any copy twice.

use chrono::NaiveDateTime;
use mail::mails::{BroadcastMessage, BroadcastRecipient};
use platform::audit::log;
use platform::db::new_id;
use platform::i18n::as_locale;
use platform::text::{js_len, js_trim};
use platform::time::iso;
use platform::{Error, ErrorCode, Platform, Result};
use serde::Serialize;
use serde_json::Value;

pub const MAX_SUBJECT: usize = 200;
pub const MAX_BODY: usize = 20_000;
pub const MAX_SELECTED: usize = 1_000;
/// A SENDING broadcast with no recipient row left (recorded before they existed) stops blocking a new one after this
/// long. One with rows left blocks, however old (a large or resumed one can take hours).
const STALE_MS: i64 = 3_600_000;
/// A copy claimed this long ago and still SENDING was cut by a crash mid-send: counted as failed, never resent.
const CLAIM_STALE_MS: i64 = 5 * 60_000;
/// A SENDING broadcast that took no copy for this long has no delivery running: [`resume_broadcasts`] picks it up.
const RESUME_IDLE_MS: i64 = 60_000;
/// While a copy is being mailed its claim is refreshed this often, so a slow SMTP server never looks like an idle delivery.
pub const HEARTBEAT: std::time::Duration = std::time::Duration::from_secs(20);

/// `reachable`: verified, not banned, not deleted, not a seeded demo account.
const REACHABLE: &str = r#"u."deletedAt" IS NULL AND u."bannedAt" IS NULL AND u."emailVerifiedAt" IS NOT NULL AND NOT (u."email" LIKE '%' || '@onlycase.local')"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Audience {
    All,
    Creators,
    Selected,
}

impl Audience {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "ALL" => Self::All,
            "CREATORS" => Self::Creators,
            "SELECTED" => Self::Selected,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::All => "ALL",
            Self::Creators => "CREATORS",
            Self::Selected => "SELECTED",
        }
    }
}

/// `BroadcastInput`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BroadcastInput {
    pub subject: String,
    pub body: String,
    pub html: Option<bool>,
    pub audience: Audience,
    pub user_ids: Option<Vec<String>>,
}

/// `broadcastBody.parse(...)`: subject (≤ 200), body (≤ 20 000), html (optional boolean), audience (enum), userIds
/// (optional array of ≤ 1 000 strings). Unknown keys are ignored; `null` is not "optional".
pub fn parse_broadcast_body(v: &Value) -> Result<BroadcastInput> {
    let obj = v.as_object().ok_or_else(|| Error::invalid(&[], "Invalid input: expected object"))?;
    let string = |key: &str, max: usize| -> Result<String> {
        let s = obj.get(key).and_then(Value::as_str).ok_or_else(|| Error::invalid(&[key], "Invalid input: expected string"))?;
        if js_len(s) > max {
            return Err(Error::invalid(&[key], format!("Too big: expected string to have <={max} characters")));
        }
        Ok(s.to_string())
    };
    let subject = string("subject", MAX_SUBJECT)?;
    let body = string("body", MAX_BODY)?;
    let html = match obj.get("html") {
        None => None,
        Some(Value::Bool(b)) => Some(*b),
        Some(_) => return Err(Error::invalid(&["html"], "Invalid input: expected boolean")),
    };
    let audience = obj
        .get("audience")
        .and_then(Value::as_str)
        .and_then(Audience::parse)
        .ok_or_else(|| Error::invalid(&["audience"], "Invalid option: expected one of \"ALL\"|\"CREATORS\"|\"SELECTED\""))?;
    let user_ids = match obj.get("userIds") {
        None => None,
        Some(Value::Array(items)) => {
            if items.len() > MAX_SELECTED {
                return Err(Error::invalid(&["userIds"], "Too big: expected array to have <=1000 items"));
            }
            let ids = items.iter().map(|i| i.as_str().map(str::to_string)).collect::<Option<Vec<_>>>();
            Some(ids.ok_or_else(|| Error::invalid(&["userIds"], "Invalid input: expected string"))?)
        }
        Some(_) => return Err(Error::invalid(&["userIds"], "Invalid input: expected array")),
    };
    Ok(BroadcastInput { subject, body, html, audience, user_ids })
}

/// What `clean()` returns: trimmed texts, `html` defaulted to false, selected ids de-duplicated (first occurrence kept).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanMessage {
    pub subject: String,
    pub body: String,
    pub html: bool,
    pub audience: Audience,
    pub user_ids: Vec<String>,
}

/// `clean()`.
pub fn clean(input: &BroadcastInput) -> Result<CleanMessage> {
    let subject = js_trim(&input.subject).to_string();
    let body = js_trim(&input.body).to_string();
    if subject.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Write a subject."));
    }
    if body.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Write a message."));
    }
    if js_len(&subject) > MAX_SUBJECT || js_len(&body) > MAX_BODY {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "This message is too long."));
    }
    let mut user_ids: Vec<String> = Vec::new();
    for id in input.user_ids.iter().flatten() {
        if !user_ids.contains(id) {
            user_ids.push(id.clone());
        }
    }
    if input.audience == Audience::Selected && user_ids.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Select at least one member."));
    }
    if user_ids.len() > MAX_SELECTED {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Too many members selected."));
    }
    Ok(CleanMessage { subject, body, html: input.html.unwrap_or(false), audience: input.audience, user_ids })
}

/// `Recipient`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, sqlx::FromRow)]
pub struct Recipient {
    pub email: String,
    pub username: String,
    pub locale: String,
}

fn audience_where(audience: Audience) -> String {
    match audience {
        Audience::All => REACHABLE.to_string(),
        Audience::Creators => format!(r#"{REACHABLE} AND EXISTS (SELECT 1 FROM "Creator" c WHERE c."userId" = u."id" AND c."active" = true)"#),
        Audience::Selected => format!(r#"{REACHABLE} AND u."id" = ANY($1)"#),
    }
}

#[derive(sqlx::FromRow)]
struct RecipientRow {
    id: String,
    email: String,
    username: String,
    locale: String,
}

async fn recipient_rows(p: &Platform, audience: Audience, user_ids: &[String]) -> Result<Vec<RecipientRow>> {
    let sql = format!(r#"SELECT u."id", u."email", u."username", u."locale" FROM "User" u WHERE {} AND ($1::text[] IS NOT NULL) ORDER BY u."createdAt" ASC"#, audience_where(audience));
    Ok(sqlx::query_as(&sql).bind(user_ids).fetch_all(&p.pool).await?)
}

/// `recipientsOf`: who an audience reaches right now, oldest accounts first.
pub async fn recipients_of(p: &Platform, audience: Audience, user_ids: &[String]) -> Result<Vec<Recipient>> {
    let rows = recipient_rows(p, audience, user_ids).await?;
    Ok(rows.into_iter().map(|r| Recipient { email: r.email, username: r.username, locale: r.locale }).collect())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AudienceCounts {
    pub all: i64,
    pub creators: i64,
}

/// `audienceCounts`: how many members each audience reaches right now (shown before sending).
pub async fn audience_counts(p: &Platform) -> Result<AudienceCounts> {
    let count = |audience| {
        let sql = format!(r#"SELECT count(*) FROM "User" u WHERE {}"#, audience_where(audience));
        async move { sqlx::query_scalar::<_, i64>(&sql).fetch_one(&p.pool).await }
    };
    Ok(AudienceCounts { all: count(Audience::All).await?, creators: count(Audience::Creators).await? })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, sqlx::FromRow)]
pub struct RecipientChoice {
    pub id: String,
    pub username: String,
    pub email: String,
    pub role: String,
}

/// `searchRecipients`: members that can be picked for a SELECTED broadcast, by username or email (case-insensitive
/// substring, query trimmed and cut at 60); newest first without a query. At most 30.
pub async fn search_recipients(p: &Platform, query: &str) -> Result<Vec<RecipientChoice>> {
    let q = crate::moderation::search_query(query);
    let (filter, order) = if q.is_empty() {
        ("$1::text IS NOT NULL", r#"u."createdAt" DESC"#)
    } else {
        (r#"(u."username" ILIKE '%' || $1 || '%' OR u."email" ILIKE '%' || $1 || '%')"#, r#"u."username" ASC"#)
    };
    let sql = format!(r#"SELECT u."id", u."username", u."email", u."role"::text AS "role" FROM "User" u WHERE {REACHABLE} AND {filter} ORDER BY {order} LIMIT 30"#);
    Ok(sqlx::query_as(&sql).bind(&q).fetch_all(&p.pool).await?)
}

fn message_of(msg: &CleanMessage) -> BroadcastMessage {
    BroadcastMessage { subject: msg.subject.clone(), body: msg.body.clone(), html: Some(msg.html) }
}

/// `sendBroadcastTest`: the message goes to the super admin only, personalized as they would see it (kind
/// `BROADCAST_TEST`). Nothing is recorded; the audience is not checked.
pub async fn send_broadcast_test(p: &Platform, admin: &Recipient, input: &BroadcastInput) -> Result<()> {
    let msg = clean(&BroadcastInput { audience: Audience::All, ..input.clone() })?;
    let to = BroadcastRecipient { email: admin.email.clone(), username: admin.username.clone() };
    let mut m = mail::mails::broadcast(p, &to, &message_of(&msg), as_locale(Some(&admin.locale)));
    m.kind = "BROADCAST_TEST".into();
    mail::send_mail(p, m).await
}

/// The `Broadcast` row.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct Broadcast {
    pub id: String,
    pub admin_id: Option<String>,
    pub subject: String,
    pub body: String,
    pub html: bool,
    pub audience: String,
    pub status: String,
    pub recipient_count: i32,
    pub sent_count: i32,
    pub failed_count: i32,
    pub created_at: NaiveDateTime,
    pub finished_at: Option<NaiveDateTime>,
}

const BROADCAST_COLUMNS: &str = r#""id", "adminId", "subject", "body", "html", "audience"::text AS "audience", "status"::text AS "status",
    "recipientCount", "sentCount", "failedCount", "createdAt", "finishedAt""#;

/// `createBroadcast`: records the broadcast (and journals it) and returns who it goes to; the caller then runs
/// [`deliver_broadcast`]. Refused while another broadcast of the last hour is still sending.
pub async fn create_broadcast(p: &Platform, admin_id: &str, input: &BroadcastInput) -> Result<(Broadcast, Vec<Recipient>)> {
    let msg = clean(input)?;
    let now = p.now();
    let busy: Option<String> = sqlx::query_scalar(
        r#"SELECT b."id" FROM "Broadcast" b WHERE b."status" = 'SENDING'
             AND (EXISTS (SELECT 1 FROM "BroadcastRecipient" r WHERE r."broadcastId" = b."id") OR b."createdAt" > $1) LIMIT 1"#,
    )
        .bind(now - chrono::Duration::milliseconds(STALE_MS))
        .fetch_optional(&p.pool)
        .await?;
    if busy.is_some() {
        return Err(Error::msg(ErrorCode::BROADCAST_IN_PROGRESS, "Another email is still being sent. Wait until it's done."));
    }
    let rows = recipient_rows(p, msg.audience, &msg.user_ids).await?;
    if rows.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "No member can receive this email."));
    }
    let mut tx = p.pool.begin().await?;
    let broadcast: Broadcast = sqlx::query_as(&format!(
        r#"INSERT INTO "Broadcast" ("id", "adminId", "subject", "body", "html", "audience", "recipientCount", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6::"BroadcastAudience", $7, $8) RETURNING {BROADCAST_COLUMNS}"#
    ))
    .bind(new_id())
    .bind(admin_id)
    .bind(&msg.subject)
    .bind(&msg.body)
    .bind(msg.html)
    .bind(msg.audience.as_str())
    .bind(rows.len() as i32)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
    sqlx::query(
        r#"INSERT INTO "BroadcastRecipient" ("broadcastId", "userId", "position")
           SELECT $1, u.id, (u.n - 1)::int FROM unnest($2::text[]) WITH ORDINALITY AS u(id, n)"#,
    )
    .bind(&broadcast.id)
    .bind(&ids)
    .execute(&mut *tx)
    .await?;
    let recipients: Vec<Recipient> = rows.into_iter().map(|r| Recipient { email: r.email, username: r.username, locale: r.locale }).collect();
    let summary = format!("{}{} · {}", msg.audience.as_str().to_lowercase(), if msg.html { " · html" } else { "" }, recipients.len());
    log(&mut tx, Some(admin_id), "SEND_BROADCAST", "broadcast", &broadcast.id, &msg.subject, Some(&summary), now).await?;
    tx.commit().await?;
    Ok((broadcast, recipients))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Delivery {
    pub sent: i32,
    pub failed: i32,
    /// Every copy is done and the broadcast is SENT (false: stopped by the shutdown, to be resumed).
    pub finished: bool,
}

/// Sent, failed and still to do (PENDING or SENDING) copies of a broadcast.
async fn progress(p: &Platform, broadcast_id: &str) -> Result<(i32, i32, i64)> {
    let (sent, failed, left): (i64, i64, i64) = sqlx::query_as(
        r#"SELECT count(*) FILTER (WHERE "status" = 'SENT'), count(*) FILTER (WHERE "status" = 'FAILED'),
                  count(*) FILTER (WHERE "status" IN ('PENDING', 'SENDING'))
           FROM "BroadcastRecipient" WHERE "broadcastId" = $1"#,
    )
    .bind(broadcast_id)
    .fetch_one(&p.pool)
    .await?;
    Ok((sent as i32, failed as i32, left))
}

/// Saves the counters, only while still SENDING (a delivery that finished first may have dropped the rows).
async fn flush(p: &Platform, broadcast_id: &str) -> Result<()> {
    let (sent, failed, _) = progress(p, broadcast_id).await?;
    sqlx::query(r#"UPDATE "Broadcast" SET "sentCount" = $2, "failedCount" = $3 WHERE "id" = $1 AND "status" = 'SENDING'"#)
        .bind(broadcast_id)
        .bind(sent)
        .bind(failed)
        .execute(&p.pool)
        .await?;
    Ok(())
}

/// `deliverBroadcast`: sends the copies still pending, one at a time (gentle on the SMTP server); a failure is counted
/// and does not stop the others; the counters are saved every 10 copies. Each copy is claimed (PENDING → SENDING) before
/// it is mailed, so two deliveries never send one twice. Stops before the next copy once `stopping()` (the server is
/// shutting down); [`resume_broadcasts`] finishes it later. A member no longer reachable when their turn comes is counted
/// as failed and not mailed. The last delivery to finish marks the broadcast SENT and drops its recipient rows.
///
/// At most once, by design: a copy cut mid-send by a crash, or one that left but whose email-log write then failed, is
/// counted as FAILED and never resent. So `sent_count` can come out slightly low, never a member mailed twice.
pub async fn deliver_broadcast(p: &Platform, broadcast_id: &str, stopping: &(dyn Fn() -> bool + Send + Sync)) -> Result<Delivery> {
    deliver_broadcast_with(p, broadcast_id, stopping, HEARTBEAT).await
}

/// [`deliver_broadcast`] with the claim refreshed every `heartbeat` while a copy is being mailed (tests use a short one).
pub async fn deliver_broadcast_with(
    p: &Platform,
    broadcast_id: &str,
    stopping: &(dyn Fn() -> bool + Send + Sync),
    heartbeat: std::time::Duration,
) -> Result<Delivery> {
    let b: Option<Broadcast> = sqlx::query_as(&format!(r#"SELECT {BROADCAST_COLUMNS} FROM "Broadcast" WHERE "id" = $1"#))
        .bind(broadcast_id)
        .fetch_optional(&p.pool)
        .await?;
    let b = b.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let msg = message_of_broadcast(&b);
    sqlx::query(r#"UPDATE "BroadcastRecipient" SET "status" = 'FAILED' WHERE "broadcastId" = $1 AND "status" = 'SENDING' AND "claimedAt" < $2"#)
        .bind(broadcast_id)
        .bind(p.now() - chrono::Duration::milliseconds(CLAIM_STALE_MS))
        .execute(&p.pool)
        .await?;
    let mut done = 0;
    while !stopping() {
        let next: Option<String> = sqlx::query_scalar(
            r#"SELECT "userId" FROM "BroadcastRecipient" WHERE "broadcastId" = $1 AND "status" = 'PENDING' ORDER BY "position" ASC LIMIT 1"#,
        )
        .bind(broadcast_id)
        .fetch_optional(&p.pool)
        .await?;
        let Some(user_id) = next else { break };
        let claimed = sqlx::query(
            r#"UPDATE "BroadcastRecipient" SET "status" = 'SENDING', "claimedAt" = $3 WHERE "broadcastId" = $1 AND "userId" = $2 AND "status" = 'PENDING'"#,
        )
        .bind(broadcast_id)
        .bind(&user_id)
        .bind(p.now())
        .execute(&p.pool)
        .await?;
        if claimed.rows_affected() == 0 {
            continue; // another delivery took it
        }
        let r: Option<Recipient> = sqlx::query_as(&format!(r#"SELECT u."email", u."username", u."locale" FROM "User" u WHERE {REACHABLE} AND u."id" = $1"#))
            .bind(&user_id)
            .fetch_optional(&p.pool)
            .await?;
        let mut status = "FAILED";
        if let Some(r) = r {
            let to = BroadcastRecipient { email: r.email.clone(), username: r.username.clone() };
            let send = mail::send_mail(p, mail::mails::broadcast(p, &to, &msg, as_locale(Some(&r.locale))));
            tokio::pin!(send);
            let mut beat = tokio::time::interval_at(tokio::time::Instant::now() + heartbeat, heartbeat);
            let sent = loop {
                tokio::select! {
                    res = &mut send => break res,
                    _ = beat.tick() => {
                        let _ = sqlx::query(r#"UPDATE "BroadcastRecipient" SET "claimedAt" = $3 WHERE "broadcastId" = $1 AND "userId" = $2 AND "status" = 'SENDING'"#)
                            .bind(broadcast_id)
                            .bind(&user_id)
                            .bind(p.now())
                            .execute(&p.pool)
                            .await;
                    }
                }
            };
            match sent {
                Ok(()) => status = "SENT",
                Err(e) => eprintln!("[broadcast {broadcast_id}] {}: {}", r.email, e.message()),
            }
        }
        sqlx::query(r#"UPDATE "BroadcastRecipient" SET "status" = $3::"BroadcastRecipientStatus" WHERE "broadcastId" = $1 AND "userId" = $2"#)
            .bind(broadcast_id)
            .bind(&user_id)
            .bind(status)
            .execute(&p.pool)
            .await?;
        done += 1;
        if done % 10 == 0 {
            flush(p, broadcast_id).await?;
        }
    }
    let (sent, failed, left) = progress(p, broadcast_id).await?;
    if left > 0 {
        flush(p, broadcast_id).await?;
        return Ok(Delivery { sent, failed, finished: false });
    }
    let mut tx = p.pool.begin().await?;
    let finished = sqlx::query(
        r#"UPDATE "Broadcast" SET "sentCount" = $2, "failedCount" = $3, "status" = 'SENT', "finishedAt" = $4 WHERE "id" = $1 AND "status" = 'SENDING'"#,
    )
    .bind(broadcast_id)
    .bind(sent)
    .bind(failed)
    .bind(p.now())
    .execute(&mut *tx)
    .await?;
    if finished.rows_affected() == 1 {
        sqlx::query(r#"DELETE FROM "BroadcastRecipient" WHERE "broadcastId" = $1"#).bind(broadcast_id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Delivery { sent, failed, finished: true })
}

/// `closeStuckBroadcasts`: a broadcast SENDING with no recipient row at all (recorded before the rows existed, or every
/// recipient's account removed since) has nothing left to deliver: it is closed as SENT, its counters read from the
/// email log (copies of kind BROADCAST between its creation and the next broadcast), never lowered. Returns how many.
async fn close_stuck_broadcasts(p: &Platform) -> Result<usize> {
    let stuck: Vec<String> = sqlx::query_scalar(
        r#"SELECT b."id" FROM "Broadcast" b WHERE b."status" = 'SENDING'
             AND NOT EXISTS (SELECT 1 FROM "BroadcastRecipient" r WHERE r."broadcastId" = b."id") ORDER BY b."createdAt" ASC"#,
    )
    .fetch_all(&p.pool)
    .await?;
    for id in &stuck {
        sqlx::query(
            r#"WITH b AS (SELECT "createdAt" AS since,
                                 (SELECT min(n."createdAt") FROM "Broadcast" n WHERE n."createdAt" > o."createdAt") AS until
                          FROM "Broadcast" o WHERE o."id" = $1),
                    log AS (SELECT count(*) FILTER (WHERE l."status" = 'SENT')::int AS sent, count(*) FILTER (WHERE l."status" = 'FAILED')::int AS failed
                            FROM "EmailLog" l, b WHERE l."kind" = 'BROADCAST' AND l."createdAt" >= b.since AND (b.until IS NULL OR l."createdAt" < b.until))
               UPDATE "Broadcast" SET "status" = 'SENT', "finishedAt" = $2,
                      "sentCount" = GREATEST("sentCount", (SELECT sent FROM log)), "failedCount" = GREATEST("failedCount", (SELECT failed FROM log))
               WHERE "id" = $1 AND "status" = 'SENDING'"#,
        )
        .bind(id)
        .bind(p.now())
        .execute(&p.pool)
        .await?;
        println!("[broadcast {id}] nothing left to deliver: closed");
    }
    Ok(stuck.len())
}

/// `resumeBroadcasts` (background job, every minute): finishes the broadcasts a restart cut short, those still SENDING
/// with recipient rows left that no delivery has touched for a minute (never racing the one the send request started; a
/// copy being mailed keeps its claim fresh). First closes the SENDING ones with no row left. Returns how many it resumed.
pub async fn resume_broadcasts(p: &Platform, stopping: &(dyn Fn() -> bool + Send + Sync)) -> Result<usize> {
    close_stuck_broadcasts(p).await?;
    let idle = p.now() - chrono::Duration::milliseconds(RESUME_IDLE_MS);
    let cut: Vec<String> = sqlx::query_scalar(
        r#"SELECT b."id" FROM "Broadcast" b
           WHERE b."status" = 'SENDING' AND b."createdAt" < $1
             AND EXISTS (SELECT 1 FROM "BroadcastRecipient" r WHERE r."broadcastId" = b."id")
             AND NOT EXISTS (SELECT 1 FROM "BroadcastRecipient" r WHERE r."broadcastId" = b."id" AND r."claimedAt" >= $1)
           ORDER BY b."createdAt" ASC"#,
    )
    .bind(idle)
    .fetch_all(&p.pool)
    .await?;
    for id in &cut {
        println!("[broadcast {id}] resuming the delivery");
        deliver_broadcast(p, id, stopping).await?;
    }
    Ok(cut.len())
}

/// The message of a recorded broadcast (`deliverBroadcast(b.id, b, …)`).
pub fn message_of_broadcast(b: &Broadcast) -> BroadcastMessage {
    BroadcastMessage { subject: b.subject.clone(), body: b.body.clone(), html: Some(b.html) }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastView {
    pub id: String,
    pub subject: String,
    pub body: String,
    pub html: bool,
    pub audience: String,
    pub status: String,
    pub recipient_count: i32,
    pub sent_count: i32,
    pub failed_count: i32,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub finished_at: Option<NaiveDateTime>,
    pub by: Option<String>,
}

/// `listBroadcasts`: history for the admin panel, newest first (50).
pub async fn list_broadcasts(p: &Platform) -> Result<Vec<BroadcastView>> {
    let rows: Vec<(Broadcast, Option<String>)> = sqlx::query_as::<_, BroadcastWithAdmin>(
        r#"SELECT b."id", b."adminId", b."subject", b."body", b."html", b."audience"::text AS "audience", b."status"::text AS "status",
                  b."recipientCount", b."sentCount", b."failedCount", b."createdAt", b."finishedAt", u."username" AS "adminUsername"
           FROM "Broadcast" b LEFT JOIN "User" u ON u."id" = b."adminId" ORDER BY b."createdAt" DESC LIMIT 50"#,
    )
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .map(|r| (r.broadcast, r.admin_username))
    .collect();
    Ok(rows
        .into_iter()
        .map(|(b, by)| BroadcastView {
            id: b.id,
            subject: b.subject,
            body: b.body,
            html: b.html,
            audience: b.audience,
            status: b.status,
            recipient_count: b.recipient_count,
            sent_count: b.sent_count,
            failed_count: b.failed_count,
            created_at: b.created_at,
            finished_at: b.finished_at,
            by,
        })
        .collect())
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct BroadcastWithAdmin {
    #[sqlx(flatten)]
    broadcast: Broadcast,
    admin_username: Option<String>,
}

/// One copy of a broadcast, from the email log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct BroadcastCopy {
    pub id: String,
    pub to: String,
    /// SENT or FAILED.
    pub status: String,
    pub error: Option<String>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    /// The account with that address, if any.
    #[sqlx(skip)]
    pub username: Option<String>,
}

/// `broadcastRecipients`: who a broadcast went to, and whether each copy left, read from the email log (kind
/// BROADCAST) between the moment it was recorded and the moment it finished (+1 s), never past the next broadcast
/// (only one is ever sending at a time). Gone once the log rows are dropped (`EMAIL_LOG_DAYS`).
pub async fn broadcast_recipients(p: &Platform, broadcast_id: &str) -> Result<Vec<BroadcastCopy>> {
    let b: Option<(NaiveDateTime, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "createdAt", "finishedAt" FROM "Broadcast" WHERE "id" = $1"#).bind(broadcast_id).fetch_optional(&p.pool).await?;
    let (created_at, finished_at) = b.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let next: Option<NaiveDateTime> =
        sqlx::query_scalar(r#"SELECT "createdAt" FROM "Broadcast" WHERE "createdAt" > $1 ORDER BY "createdAt" ASC LIMIT 1"#).bind(created_at).fetch_optional(&p.pool).await?;
    let finished_end = finished_at.unwrap_or_else(|| p.now()) + chrono::Duration::milliseconds(1000);
    let end = match next {
        Some(n) if n < finished_end => n,
        _ => finished_end,
    };
    let mut rows: Vec<BroadcastCopy> = sqlx::query_as(
        r#"SELECT "id", "to", "status"::text AS "status", "error", "createdAt" FROM "EmailLog"
           WHERE "kind" = 'BROADCAST' AND "createdAt" >= $1 AND "createdAt" <= $2 ORDER BY "createdAt" ASC, "id" ASC"#,
    )
    .bind(created_at)
    .bind(end)
    .fetch_all(&p.pool)
    .await?;
    let mut tos: Vec<String> = rows.iter().map(|r| r.to.clone()).collect();
    tos.sort();
    tos.dedup();
    let owners: Vec<(String, String)> =
        sqlx::query_as(r#"SELECT "email", "username" FROM "User" WHERE LOWER("email") = ANY(SELECT LOWER(x) FROM unnest($1::text[]) AS x)"#).bind(&tos).fetch_all(&p.pool).await?;
    // `new Map(owners…)`: the last account wins for an address written twice with different cases.
    let mut usernames = std::collections::HashMap::new();
    for (email, username) in owners {
        usernames.insert(email.to_lowercase(), username);
    }
    for r in &mut rows {
        r.username = usernames.get(&r.to).cloned();
    }
    Ok(rows)
}
