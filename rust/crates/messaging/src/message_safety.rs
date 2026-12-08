//! Blocks, message reports and their moderation (`src/server/message-safety.ts`).

use std::collections::{HashMap, HashSet};

use chrono::NaiveDateTime;
use platform::audit::log;
use platform::db::new_id;
use platform::error::{Error, ErrorCode, Result};
use platform::ratelimit::rate_limit;
use platform::text::note;
use platform::time::iso;
use platform::i18n::{t, translate};
use platform::{vars, AppState, Platform};
use serde::Serialize;

pub const MESSAGE_REPORT_REASONS: [&str; 6] = ["HARASSMENT", "SEXUAL_SOLICITATION", "THREAT", "SPAM", "MINOR", "OTHER"];
pub const MAX_REPORT_DETAILS: usize = 500;
/// Reasons shown first in the moderation queue.
pub const SERIOUS: [&str; 2] = ["THREAT", "MINOR"];
const CONTEXT_MESSAGES: i64 = 5;

/// The two sides of a conversation (the user who started it, and the creator's account).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConvSides {
    pub id: String,
    pub user_id: String,
    pub creator_user_id: String,
}

/// `otherUserId`: the other side of a conversation, from `me`'s point of view.
pub fn other_user_id(c: &ConvSides, me: &str) -> String {
    if c.user_id == me {
        c.creator_user_id.clone()
    } else {
        c.user_id.clone()
    }
}

/// `isBlockedBetween`: true when either person blocked the other.
pub async fn is_blocked_between(p: &Platform, a: &str, b: &str) -> Result<bool> {
    let n: i64 = sqlx::query_scalar(
        r#"SELECT count(*) FROM "UserBlock" WHERE ("blockerId" = $1 AND "blockedId" = $2) OR ("blockerId" = $2 AND "blockedId" = $1)"#,
    )
    .bind(a)
    .bind(b)
    .fetch_one(&p.pool)
    .await?;
    Ok(n > 0)
}

/// `blockStateFor`: "me" (I blocked), "locked" (the other did; who is not said), or `None`.
pub async fn block_state_for(p: &Platform, me: &str, other: &str) -> Result<Option<&'static str>> {
    let blockers: Vec<String> = sqlx::query_scalar(
        r#"SELECT "blockerId" FROM "UserBlock" WHERE ("blockerId" = $1 AND "blockedId" = $2) OR ("blockerId" = $2 AND "blockedId" = $1)"#,
    )
    .bind(me)
    .bind(other)
    .fetch_all(&p.pool)
    .await?;
    if blockers.iter().any(|b| b == me) {
        return Ok(Some("me"));
    }
    Ok((!blockers.is_empty()).then_some("locked"))
}

/// `reportedMessageIds`: messages of this conversation that `me` already reported.
pub async fn reported_message_ids(p: &Platform, me: &str, conversation_id: &str) -> Result<HashSet<String>> {
    let ids: Vec<String> = sqlx::query_scalar(
        r#"SELECT "messageId" FROM "MessageReport" WHERE "reporterId" = $1 AND "conversationId" = $2 AND "messageId" IS NOT NULL"#,
    )
    .bind(me)
    .bind(conversation_id)
    .fetch_all(&p.pool)
    .await?;
    Ok(ids.into_iter().collect())
}

/// What a member reports: one message (`message_id`) or the whole conversation.
#[derive(Debug, Clone, Default)]
pub struct ReportInput {
    pub message_id: Option<String>,
    pub reason: String,
    pub details: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Reported {
    pub reported: bool,
}

/// `reportMessage`: reports a message received from the other side, or the whole conversation. Only a participant
/// can report (checked by the caller), and never their own messages.
pub async fn report_message(p: &AppState, me: &str, conv: &ConvSides, input: &ReportInput) -> Result<Reported> {
    if !MESSAGE_REPORT_REASONS.contains(&input.reason.as_str()) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Pick a reason."));
    }
    let details = note(input.details.as_deref(), MAX_REPORT_DETAILS);
    if input.reason == "OTHER" && details.is_none() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Tell us what is wrong."));
    }
    let reported_user_id = other_user_id(conv, me);

    let mut body_snapshot: Option<String> = None;
    match input.message_id.as_deref().filter(|m| !m.is_empty()) {
        Some(message_id) => {
            let m: Option<(String, String)> = sqlx::query_as(r#"SELECT "senderId", "body" FROM "Message" WHERE "id" = $1 AND "conversationId" = $2"#)
                .bind(message_id)
                .bind(&conv.id)
                .fetch_optional(&p.pool)
                .await?;
            let (sender, body) = m.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
            if sender == me {
                return Err(Error::msg(ErrorCode::INVALID_INPUT, "You cannot report your own message."));
            }
            body_snapshot = Some(body);
        }
        None => {
            let open: i64 = sqlx::query_scalar(
                r#"SELECT count(*) FROM "MessageReport" WHERE "reporterId" = $1 AND "conversationId" = $2 AND "messageId" IS NULL AND "status" = 'OPEN'"#,
            )
            .bind(me)
            .bind(&conv.id)
            .fetch_one(&p.pool)
            .await?;
            if open > 0 {
                return Err(Error::msg(ErrorCode::INVALID_INPUT, "You already reported this conversation."));
            }
        }
    }
    rate_limit(p, &format!("msgreport:{me}"), 10, std::time::Duration::from_secs(3600)).await?;

    let created = sqlx::query(
        r#"INSERT INTO "MessageReport" ("id", "reporterId", "reportedUserId", "conversationId", "messageId", "bodySnapshot", "reason", "details", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7::"MessageReportReason", $8, $9)"#,
    )
    .bind(new_id())
    .bind(me)
    .bind(&reported_user_id)
    .bind(&conv.id)
    // `input.messageId ?? null`: an empty string is kept (and fails on the foreign key, as in Node).
    .bind(input.message_id.as_deref())
    .bind(&body_snapshot)
    .bind(&input.reason)
    .bind(&details)
    .bind(p.now())
    .execute(&p.pool)
    .await
    .map_err(Error::from);
    match created {
        Err(e) if e.is_unique_violation() => Err(Error::msg(ErrorCode::INVALID_INPUT, "You already reported this message.")),
        Err(e) => Err(e),
        Ok(_) => {
            notify_message_report(p, me, &reported_user_id, &input.reason, body_snapshot, details).await?;
            Ok(Reported { reported: true })
        }
    }
}

/// The label of a message report reason, as the member picked it (`MESSAGE_REASON_LABEL`).
pub fn message_reason_label(reason: &str) -> &'static str {
    match reason {
        "HARASSMENT" => "Harassment or insults",
        "SEXUAL_SOLICITATION" => "Unwanted sexual content or requests",
        "THREAT" => "Threats",
        "SPAM" => "Spam or scam",
        "MINOR" => "Involves a minor",
        _ => "Something else",
    }
}

/// Emails the moderators about a new message report (not awaited); "urgent" in the subject for a serious reason.
async fn notify_message_report(p: &AppState, me: &str, reported: &str, reason: &str, body: Option<String>, details: Option<String>) -> Result<()> {
    let users: Vec<(String, String)> =
        sqlx::query_as(r#"SELECT "id", "username" FROM "User" WHERE "id" = ANY($1)"#).bind(vec![me.to_string(), reported.to_string()]).fetch_all(&p.pool).await?;
    let name = |id: &str| users.iter().find(|(u, _)| u == id).map(|(_, n)| n.clone()).unwrap_or_else(|| "?".into());
    let (reporter, reported) = (name(me), name(reported));
    let v = move || vars! { "reporter" => &reporter, "reported" => &reported };
    let subject_vars = v.clone();
    let serious = SERIOUS.contains(&reason);
    let label = message_reason_label(reason);
    mail::review_alerts::spawn_notify_review(
        p,
        mail::review_alerts::ReviewAlert {
            kind: "MESSAGE_REPORTED",
            section: mail::review_alerts::ReviewSection::Messages,
            subject: Box::new(move |l| {
                let template = if serious { "Urgent message report against @{reported}" } else { "Message report against @{reported}" };
                translate(l, template, &subject_vars())
            }),
            lines: Box::new(move |l| {
                let first = if body.is_some() { "@{reporter} reported a message from @{reported}:" } else { "@{reporter} reported their conversation with @{reported}." };
                vec![
                    Some(translate(l, first, &v())),
                    body.as_ref().map(|b| format!("« {b} »")),
                    Some(translate(l, "Reason: {reason}", &vars! { "reason" => t(l, label) })),
                    details.as_ref().map(|d| format!("« {d} »")),
                ]
            }),
        },
    );
    Ok(())
}

/// `blockUser`.
pub async fn block_user(p: &Platform, me: &str, other: &str) -> Result<()> {
    if me == other {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "You cannot block yourself."));
    }
    sqlx::query(r#"INSERT INTO "UserBlock" ("blockerId", "blockedId", "createdAt") VALUES ($1, $2, $3) ON CONFLICT ("blockerId", "blockedId") DO NOTHING"#)
        .bind(me)
        .bind(other)
        .bind(p.now())
        .execute(&p.pool)
        .await?;
    Ok(())
}

/// `unblockUser`.
pub async fn unblock_user(p: &Platform, me: &str, other: &str) -> Result<()> {
    sqlx::query(r#"DELETE FROM "UserBlock" WHERE "blockerId" = $1 AND "blockedId" = $2"#).bind(me).bind(other).execute(&p.pool).await?;
    Ok(())
}

/* ---------- Moderation (admins only; the routes check the role) ---------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReportView {
    /// Awaiting review: serious first, then oldest.
    Open,
    /// Already handled: latest first.
    Done,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReportedUser {
    pub id: String,
    pub username: String,
    pub banned: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageReportItem {
    pub id: String,
    pub reason: String,
    pub details: Option<String>,
    pub status: String,
    pub created_at: String,
    pub reporter: String,
    pub reported: ReportedUser,
    pub conversation_id: String,
    pub message_id: Option<String>,
    pub message: Option<String>,
    pub serious: bool,
    /// How many reports about this person are still open.
    pub open_against_user: i64,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ReportRow {
    id: String,
    reason: String,
    details: Option<String>,
    status: String,
    created_at: NaiveDateTime,
    reporter: String,
    reported_user_id: String,
    reported_username: String,
    reported_banned_at: Option<NaiveDateTime>,
    conversation_id: String,
    message_id: Option<String>,
    body_snapshot: Option<String>,
}

/// `listMessageReports(view)`.
pub async fn list_message_reports(p: &Platform, view: ReportView) -> Result<Vec<MessageReportItem>> {
    let (filter, order) = match view {
        ReportView::Open => (r#"r."status" = 'OPEN'"#, "ASC"),
        ReportView::Done => (r#"r."status" <> 'OPEN'"#, "DESC"),
    };
    let rows: Vec<ReportRow> = sqlx::query_as(&format!(
        r#"SELECT r."id", r."reason"::text AS "reason", r."details", r."status"::text AS "status", r."createdAt", rep."username" AS "reporter",
                  r."reportedUserId", ru."username" AS "reportedUsername", ru."bannedAt" AS "reportedBannedAt", r."conversationId", r."messageId", r."bodySnapshot"
           FROM "MessageReport" r JOIN "User" rep ON rep."id" = r."reporterId" JOIN "User" ru ON ru."id" = r."reportedUserId"
           WHERE {filter} ORDER BY r."createdAt" {order} LIMIT 200"#
    ))
    .fetch_all(&p.pool)
    .await?;
    let ids: Vec<String> = rows.iter().map(|r| r.reported_user_id.clone()).collect();
    let open: HashMap<String, i64> = sqlx::query_as::<_, (String, i64)>(
        r#"SELECT "reportedUserId", count(*) FROM "MessageReport" WHERE "status" = 'OPEN' AND "reportedUserId" = ANY($1) GROUP BY "reportedUserId""#,
    )
    .bind(&ids)
    .fetch_all(&p.pool)
    .await?
    .into_iter()
    .collect();
    let mut items: Vec<MessageReportItem> = rows
        .into_iter()
        .map(|r| MessageReportItem {
            serious: SERIOUS.contains(&r.reason.as_str()),
            open_against_user: open.get(&r.reported_user_id).copied().unwrap_or(0),
            id: r.id,
            reason: r.reason,
            details: r.details,
            status: r.status,
            created_at: iso::format(&r.created_at),
            reporter: r.reporter,
            reported: ReportedUser { id: r.reported_user_id, username: r.reported_username, banned: r.reported_banned_at.is_some() },
            conversation_id: r.conversation_id,
            message_id: r.message_id,
            message: r.body_snapshot,
        })
        .collect();
    if view == ReportView::Open {
        // Array.prototype.sort is stable, like sort_by.
        items.sort_by_key(|i| std::cmp::Reverse(i.serious));
    }
    Ok(items)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextMessage {
    pub id: String,
    /// "reported" or "reporter".
    pub from: &'static str,
    pub body: String,
    pub created_at: String,
    pub flagged: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ReportContext {
    pub reporter: String,
    pub reported: String,
    pub messages: Vec<ContextMessage>,
}

struct ReportHead {
    conversation_id: String,
    message_id: Option<String>,
    reported_user_id: String,
    reporter: String,
    reported: String,
}

async fn report_head(p: &Platform, report_id: &str) -> Result<Option<ReportHead>> {
    let row: Option<(String, Option<String>, String, String, String)> = sqlx::query_as(
        r#"SELECT r."conversationId", r."messageId", r."reportedUserId", rep."username", ru."username"
           FROM "MessageReport" r JOIN "User" rep ON rep."id" = r."reporterId" JOIN "User" ru ON ru."id" = r."reportedUserId" WHERE r."id" = $1"#,
    )
    .bind(report_id)
    .fetch_optional(&p.pool)
    .await?;
    Ok(row.map(|(conversation_id, message_id, reported_user_id, reporter, reported)| ReportHead { conversation_id, message_id, reported_user_id, reporter, reported }))
}

type MessageRow = (String, String, String, NaiveDateTime);

/// `getReportContext`: a few messages around the reported one (5 before, it and 5 after), or the latest 15 for a
/// conversation-level report. Each access is written to the journal (VIEW_CONVERSATION).
pub async fn get_report_context(p: &Platform, admin_id: &str, report_id: &str) -> Result<ReportContext> {
    let r = report_head(p, report_id).await?.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let target: Option<NaiveDateTime> = match &r.message_id {
        Some(id) => sqlx::query_scalar(r#"SELECT "createdAt" FROM "Message" WHERE "id" = $1"#).bind(id).fetch_optional(&p.pool).await?,
        None => None,
    };
    let at = |condition: &'static str, order: &'static str, take: i64, t: Option<NaiveDateTime>| {
        let sql = format!(
            r#"SELECT "id", "senderId", "body", "createdAt" FROM "Message" WHERE "conversationId" = $1 {condition} ORDER BY "createdAt" {order} LIMIT {take}"#
        );
        let pool = p.pool.clone();
        let conversation_id = r.conversation_id.clone();
        async move {
            let q = sqlx::query_as::<_, MessageRow>(&sql).bind(conversation_id);
            let q = match t {
                Some(t) => q.bind(t),
                None => q,
            };
            q.fetch_all(&pool).await
        }
    };
    let messages: Vec<MessageRow> = match target {
        Some(t) => {
            let mut before = at(r#"AND "createdAt" < $2"#, "DESC", CONTEXT_MESSAGES, Some(t)).await?;
            before.reverse();
            before.extend(at(r#"AND "createdAt" >= $2"#, "ASC", CONTEXT_MESSAGES + 1, Some(t)).await?);
            before
        }
        None => {
            let mut latest = at("", "DESC", 15, None).await?;
            latest.reverse();
            latest
        }
    };
    let mut conn = p.pool.acquire().await?;
    log(&mut conn, Some(admin_id), "VIEW_CONVERSATION", "conversation", &r.conversation_id, &format!("{} ↔ {}", r.reporter, r.reported), None, p.now()).await?;
    Ok(ReportContext {
        messages: messages
            .into_iter()
            .map(|(id, sender, body, created_at)| ContextMessage {
                from: if sender == r.reported_user_id { "reported" } else { "reporter" },
                flagged: Some(&id) == r.message_id.as_ref(),
                id,
                body,
                created_at: iso::format(&created_at),
            })
            .collect(),
        reporter: r.reporter,
        reported: r.reported,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MessageDecision {
    /// Nothing wrong.
    Dismiss,
    /// Justified and dealt with (no further action on the account).
    Resolve,
    /// Justified: the reported account is banned and every open report about it is settled.
    BanUser,
}

impl MessageDecision {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "dismiss" => Some(Self::Dismiss),
            "resolve" => Some(Self::Resolve),
            "ban_user" => Some(Self::BanUser),
            _ => None,
        }
    }
}

/// `decideOnMessageReport`.
/// `facts`: what the banned member reads in the statement of reasons (required to ban; `raw_note` stays in the journal).
pub async fn decide_on_message_report(p: &Platform, admin_id: &str, report_id: &str, decision: MessageDecision, raw_note: Option<&str>, facts: Option<&str>) -> Result<()> {
    // Flag dsa off: decisions on member reports work as before, without facts or a statement of reasons.
    let dsa_on = p.flags.is_enabled(platform::Flag::Dsa).await?;
    let r = report_head(p, report_id).await?.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let label = format!("{} → {}", r.reporter, r.reported);
    let now = p.now();
    let status = if decision == MessageDecision::Dismiss { "DISMISSED" } else { "ACTIONED" };
    let mut tx = p.pool.begin().await?;
    let reasons: Vec<String> = if decision == MessageDecision::BanUser {
        sqlx::query_scalar(r#"SELECT "reason"::text FROM "MessageReport" WHERE "reportedUserId" = $1 AND "status" = 'OPEN' ORDER BY "createdAt", "id""#)
            .bind(&r.reported_user_id)
            .fetch_all(&mut *tx)
            .await?
    } else {
        Vec::new()
    };
    let reasons: Vec<&str> = reasons.iter().map(|x| message_reason_label(x)).collect();
    let settled = if decision == MessageDecision::BanUser {
        sqlx::query(
            r#"UPDATE "MessageReport" SET "status" = $2::"MessageReportStatus", "resolvedById" = $3, "resolvedAt" = $4 WHERE "reportedUserId" = $1 AND "status" = 'OPEN'"#,
        )
        .bind(&r.reported_user_id)
    } else {
        sqlx::query(r#"UPDATE "MessageReport" SET "status" = $2::"MessageReportStatus", "resolvedById" = $3, "resolvedAt" = $4 WHERE "id" = $1 AND "status" = 'OPEN'"#)
            .bind(report_id)
    }
    .bind(status)
    .bind(admin_id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if settled.rows_affected() == 0 {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "This report was already handled."));
    }
    let mut statement = None;
    if decision == MessageDecision::Dismiss {
        log(&mut tx, Some(admin_id), "DISMISS_REPORTS", "conversation", &r.conversation_id, &label, raw_note, now).await?;
    } else {
        log(&mut tx, Some(admin_id), "ACTION_MESSAGE_REPORT", "conversation", &r.conversation_id, &label, raw_note, now).await?;
        if decision == MessageDecision::BanUser {
            let mut effects = moderation::dsa::Effects::default();
            effects.add_ban(moderation::moderation::ban_user_tx(&mut tx, admin_id, &r.reported_user_id, raw_note, now).await?);
            let target = format!("@{}", r.reported);
            statement = moderation::dsa::report_statement_tx(
                &mut tx,
                dsa_on,
                admin_id,
                &r.reported_user_id,
                "ACCOUNT_SUSPENDED",
                ("user", &r.reported_user_id, &target),
                &reasons,
                moderation::dsa::CONDUCT_CLAUSE,
                facts,
                effects,
                now,
            )
            .await?;
        }
    }
    tx.commit().await?;
    // Art. 17 DSA: the banned member gets the statement of reasons.
    moderation::dsa::send_statements(p, vec![statement]).await;
    Ok(())
}
