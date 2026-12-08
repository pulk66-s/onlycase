//! Digital Services Act (`src/server/dsa.ts`): notices of illegal content from anyone (art. 16), statements of reasons
//! to the person a decision affects (art. 17), internal complaints within 6 months (art. 20). Everything is journaled.
//! The acknowledgement never repeats the sender's text and is capped per recipient; a reversal undoes only what the
//! contested decision changed (`Effects`), where no later decision changed it again.

use std::collections::HashMap;

use chrono::NaiveDateTime;
use mail::dsa_email::{self, received_at_text, ComplaintOutcome, NoticeDecisionInfo, NoticeInfo, StatementInfo};
use mail::review_alerts::{spawn_notify_review, ReviewAlert, ReviewSection};
use platform::audit::log;
use platform::db::new_id;
use platform::i18n::{as_locale, t, translate};
use platform::ratelimit::rate_limit;
use platform::session::{new_token, sha256};
use platform::text::{js_slice, js_trim, note};
use platform::time::iso;
use platform::{vars, AppState, Error, ErrorCode, Locale, Platform, Result};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;

use crate::moderation::{ban_user_tx, suspend_series_tx};
use platform::legal_hold::{is_photo_held, is_series_held, is_user_held, message_held, under_takedown};

pub const NOTICE_REASONS: [&str; 8] =
    ["CHILD_SEXUAL_ABUSE", "NON_CONSENSUAL_INTIMATE", "HATE_OR_VIOLENCE", "TERRORISM", "INTELLECTUAL_PROPERTY", "PRIVACY", "SCAM_OR_FRAUD", "OTHER_ILLEGAL"];
pub const NOTICE_TARGETS: [&str; 4] = ["photo", "series", "creator", "message"];
pub const DSA_DECISIONS: [&str; 4] = ["NO_ACTION", "REMOVED", "RESTRICTED", "ACCOUNT_SUSPENDED"];
pub const DECISION_GROUNDS: [&str; 2] = ["ILLEGAL", "TERMS"];
/// The only reason a notifier may stay anonymous (art. 16(2)(c)).
pub const ANONYMOUS_REASON: &str = "CHILD_SEXUAL_ABUSE";
pub const URGENT_NOTICE_REASONS: [&str; 3] = ["CHILD_SEXUAL_ABUSE", "NON_CONSENSUAL_INTIMATE", "TERRORISM"];

pub const MAX_LOCATION: usize = 500;
pub const MAX_EXPLANATION: usize = 2000;
pub const MAX_NAME: usize = 120;
pub const MAX_CLAUSE: usize = 300;
pub const MAX_FACTS: usize = 1000;
pub const MAX_COMPLAINT: usize = 2000;
const MAX_EXCERPT: usize = 1000;
pub const NOTICES_PER_HOUR: i64 = 5;
pub const NOTICES_PER_DAY: i64 = 20;
/// Acknowledgements per recipient address and per day: past it the notice is stored, the e-mail skipped.
pub const ACKS_PER_RECIPIENT_PER_DAY: i64 = 3;
/// Acknowledgements per hour on the whole site: past it notices are stored, the e-mails skipped.
pub const ACKS_PER_HOUR_SITE_WIDE: i64 = 200;
/// At most one e-mail to the moderators per 10 minutes about new notices (one channel for urgent ones, one for the rest).
pub const NOTICE_ALERT_WINDOW: std::time::Duration = std::time::Duration::from_millis(600_000);
/// A later journal entry counts as "another decision" past this margin after the statement.
const SAME_DECISION_MS: i64 = 5_000;
pub const COMPLAINTS_PER_HOUR: i64 = 5;
/// Time to lodge an internal complaint (art. 20(1)): 6 months, counted from the decision.
pub const COMPLAINT_WINDOW_DAYS: i64 = 183;

pub const CONTENT_CLAUSE: &str = "Creator terms, art. 2 (Your content) and art. 5 (Moderation and sanctions)";
pub const CONDUCT_CLAUSE: &str = "Terms of use, art. 6 (Prohibited behavior)";

const HOUR: std::time::Duration = std::time::Duration::from_millis(3_600_000);
const DAY: std::time::Duration = std::time::Duration::from_millis(86_400_000);

/// `DECISIONS_BY_TARGET`: the decisions a moderator can take on each kind of target.
pub fn decisions_by_target(target_type: &str) -> &'static [&'static str] {
    match target_type {
        "PHOTO" | "MESSAGE" => &["NO_ACTION", "REMOVED", "ACCOUNT_SUSPENDED"],
        _ => &["NO_ACTION", "RESTRICTED", "ACCOUNT_SUSPENDED"],
    }
}

fn is_urgent(reason: &str) -> bool {
    URGENT_NOTICE_REASONS.contains(&reason)
}

/// `EMAIL`: `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`.
fn valid_email(s: &str) -> bool {
    if s.chars().any(char::is_whitespace) {
        return false;
    }
    let mut parts = s.split('@');
    let (Some(local), Some(domain), None) = (parts.next(), parts.next(), parts.next()) else { return false };
    let chars: Vec<char> = domain.chars().collect();
    !local.is_empty() && chars.iter().enumerate().any(|(i, c)| *c == '.' && i > 0 && i + 1 < chars.len())
}

fn appeal_link(p: &Platform, kind: &str, id: &str, token: &str) -> String {
    format!("{}/dsa/complaint?{kind}={}&t={}", mail::app_url(p), url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>(), url::form_urlencoded::byte_serialize(token.as_bytes()).collect::<String>())
}

/// `mailboxKey`: one mailbox, one key: lower case, no `+tag`, and for Gmail no dots in the local part.
pub fn mailbox_key(email: &str) -> String {
    let e = js_trim(email).to_lowercase();
    let Some(at) = e.rfind('@') else { return e };
    let mut local = e[..at].split('+').next().unwrap_or("").to_string();
    let mut domain = e[at + 1..].to_string();
    if domain == "gmail.com" || domain == "googlemail.com" {
        local = local.replace('.', "");
        domain = "gmail.com".into();
    }
    format!("{local}@{domain}")
}

/// `rateLimit` that answers instead of failing: false once over the limit.
async fn allowed(p: &Platform, key: &str, max: i64, window: std::time::Duration) -> Result<bool> {
    match rate_limit(p, key, max, window).await {
        Ok(()) => Ok(true),
        Err(e) if e.code() == Some(ErrorCode::RATE_LIMITED) => Ok(false),
        Err(e) => Err(e),
    }
}

/* ---------- What a decision changed ---------- */

/// A collection a decision suspended, with the status it had.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeriesPrev {
    pub id: String,
    pub prev: String,
}

/// `Effects`, stored on the statement (JSON, same keys as the TS): exactly what the decision changed, so a reversal undoes
/// that and nothing else.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Effects {
    pub photos: Vec<String>,
    pub series: Vec<SeriesPrev>,
    pub banned: bool,
    pub creator_id: Option<String>,
    pub cases: Vec<String>,
    pub message_deleted: bool,
}

impl Effects {
    /// A collection this decision suspended (`suspend_series_tx` answers `None` when it already was).
    pub fn add_suspended(&mut self, suspended: Option<(String, String)>) {
        if let Some((id, prev)) = suspended {
            self.series.push(SeriesPrev { id, prev });
        }
    }

    /// `addBan`.
    pub fn add_ban(&mut self, ban: crate::moderation::BanEffects) -> &mut Self {
        self.banned = ban.banned;
        self.creator_id = ban.creator_id;
        self.cases.extend(ban.cases);
        for (id, prev) in ban.series {
            if !self.series.iter().any(|x| x.id == id) {
                self.series.push(SeriesPrev { id, prev });
            }
        }
        self
    }
}


/* ---------- Notices (anyone) ---------- */

/// `targetKey`: the identifier in what the notifier pasted: itself, or the last segment of an address, without a leading @.
pub fn target_key(raw: &str) -> String {
    let raw = js_trim(raw);
    let path = if raw.contains('/') {
        raw.split(['?', '#']).next().unwrap_or("").split('/').filter(|s| !s.is_empty()).next_back().unwrap_or("")
    } else {
        raw
    };
    path.strip_prefix('@').unwrap_or(path).to_string()
}

#[derive(Debug, Clone)]
pub struct Resolved {
    pub target_type: &'static str,
    pub id: String,
    pub label: String,
    pub excerpt: Option<String>,
}

/// `resolveTarget`: only what the notifier can see: a photo shown publicly (not hidden, not waiting for review, its
/// collection LIVE or ARCHIVED), a collection on public view (slug or id), an active creator (handle or id), a message of a
/// conversation the signed-in notifier (`user_id`) takes part in.
pub async fn resolve_target(p: &Platform, kind: &str, raw: &str, user_id: Option<&str>) -> Result<Option<Resolved>> {
    let key = target_key(raw);
    if key.is_empty() {
        return Ok(None);
    }
    Ok(match kind {
        "photo" => sqlx::query_as::<_, (String, i32, String, String)>(
            r#"SELECT p."id", p."number", p."title", s."title" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId"
               WHERE p."id" = $1 AND p."hiddenAt" IS NULL AND p."pendingAt" IS NULL AND s."status" IN ('LIVE', 'ARCHIVED')"#,
        )
        .bind(&key)
        .fetch_optional(&p.pool)
        .await?
        .map(|(id, n, title, series)| Resolved { target_type: "PHOTO", id, label: format!("#{n} {title} ({series})"), excerpt: None }),
        "series" => sqlx::query_as::<_, (String, String, String)>(
            r#"SELECT s."id", s."title", c."handle" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId"
               WHERE (s."slug" = $1 OR s."id" = $1) AND s."status" IN ('LIVE', 'ARCHIVED') ORDER BY s."id" LIMIT 1"#,
        )
        .bind(&key)
        .fetch_optional(&p.pool)
        .await?
        .map(|(id, title, handle)| Resolved { target_type: "SERIES", id, label: format!("{title} (@{handle})"), excerpt: None }),
        "creator" => sqlx::query_as::<_, (String, String)>(r#"SELECT "id", "handle" FROM "Creator" WHERE ("handle" = $1 OR "id" = $1) AND "active" ORDER BY "id" LIMIT 1"#)
            .bind(&key)
            .fetch_optional(&p.pool)
            .await?
            .map(|(id, handle)| Resolved { target_type: "CREATOR", id, label: format!("@{handle}"), excerpt: None }),
        _ => {
            let Some(user_id) = user_id else { return Ok(None) };
            sqlx::query_as::<_, (String, String, String)>(
                r#"SELECT m."id", m."body", u."username" FROM "Message" m JOIN "User" u ON u."id" = m."senderId" JOIN "Conversation" c ON c."id" = m."conversationId"
                   JOIN "Creator" cr ON cr."id" = c."creatorId" WHERE m."id" = $1 AND (c."userId" = $2 OR cr."userId" = $2)"#,
            )
            .bind(&key)
            .bind(user_id)
            .fetch_optional(&p.pool)
            .await?
            .map(|(id, body, username)| Resolved { target_type: "MESSAGE", id, label: format!("Message from @{username}"), excerpt: Some(js_slice(&body, MAX_EXCERPT).to_string()) })
        }
    })
}

/// The body of a notice (`NoticeInput`).
#[derive(Debug, Clone, Default)]
pub struct NoticeInput {
    pub target_type: String,
    pub target_id: String,
    pub location: Option<String>,
    pub reason: String,
    pub explanation: String,
    pub name: Option<String>,
    pub email: Option<String>,
    pub good_faith: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoticeReceipt {
    pub id: String,
    pub received_at: String,
}

/// `submitNotice`: records a notice of illegal content. `ip` is the rate-limit key, `user_id` the signed-in member if any.
pub async fn submit_notice(p: &AppState, input: &NoticeInput, ip: &str, user_id: Option<&str>, locale: Locale) -> Result<NoticeReceipt> {
    if !NOTICE_TARGETS.contains(&input.target_type.as_str()) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Say what you are reporting."));
    }
    if !NOTICE_REASONS.contains(&input.reason.as_str()) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Pick a reason."));
    }
    if !input.good_faith {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Confirm that your report is accurate and made in good faith."));
    }
    let explanation = note(Some(&input.explanation), MAX_EXPLANATION).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "Explain why this content is illegal."))?;
    let name = note(input.name.as_deref(), MAX_NAME);
    let email = note(input.email.as_deref(), 254).map(|e| e.to_lowercase());
    if email.as_deref().is_some_and(|e| !valid_email(e)) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Enter a valid e-mail address."));
    }
    if input.reason != ANONYMOUS_REASON && (name.is_none() || email.is_none()) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Give your name and e-mail address: only reports of child sexual abuse material can be anonymous."));
    }
    // Counted before the lookup, so the form cannot be used to probe which identifiers exist.
    rate_limit(p, &format!("notice-h:{ip}"), NOTICES_PER_HOUR, HOUR).await?;
    rate_limit(p, &format!("notice-d:{ip}"), NOTICES_PER_DAY, DAY).await?;
    let target = resolve_target(p, &input.target_type, &input.target_id, user_id)
        .await?
        .ok_or_else(|| Error::msg(ErrorCode::NOT_FOUND, "We could not find this content. Check its address or identifier."))?;

    let location = note(input.location.as_deref(), MAX_LOCATION).unwrap_or_else(|| format!("{}:{}", input.target_type, js_trim(&input.target_id)));
    let id = new_id();
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    sqlx::query(
        r#"INSERT INTO "Notice" ("id", "targetType", "targetId", "targetLabel", "excerpt", "location", "reason", "explanation", "notifierName", "notifierEmail", "notifierId", "locale", "createdAt")
           VALUES ($1, $2::"NoticeTarget", $3, $4, $5, $6, $7::"NoticeReason", $8, $9, $10, $11, $12, $13)"#,
    )
    .bind(&id)
    .bind(target.target_type)
    .bind(&target.id)
    .bind(&target.label)
    .bind(&target.excerpt)
    .bind(&location)
    .bind(&input.reason)
    .bind(&explanation)
    .bind(&name)
    .bind(&email)
    .bind(user_id)
    .bind(locale.as_str())
    .bind(now)
    .execute(&mut *tx)
    .await?;
    let log_note = format!("{}{}", input.reason, if email.is_some() { "" } else { " (anonymous)" });
    log(&mut tx, None, "RECEIVE_NOTICE", "notice", &id, &target.label, Some(&log_note), now).await?;
    tx.commit().await?;

    let urgent = is_urgent(&input.reason);
    let ap = p.clone();
    tokio::spawn(async move { alert_moderators(&ap, urgent).await });
    // The acknowledgement carries no text from the form, and each address gets a few a day at most.
    if let Some(to) = &email {
        if allowed(p, &format!("notice-ack:{}", sha256(&mailbox_key(to))), ACKS_PER_RECIPIENT_PER_DAY, DAY).await?
            && allowed(p, "notice-ack-all", ACKS_PER_HOUR_SITE_WIDE, HOUR).await?
        {
            let info = NoticeInfo { r#ref: id.clone(), reason: input.reason.clone(), received_at: received_at_text(&now) };
            if let Err(e) = mail::send_mail(p, dsa_email::notice_received(to, &info, &mail::app_url(p), locale)).await {
                eprintln!("notice acknowledgement failed {e:?}");
            }
        }
    }
    Ok(NoticeReceipt { id, received_at: iso::format(&now) })
}

/// `alertModerators`: at most one e-mail per 10 minutes per channel (urgent / other), with the counts at that moment.
/// Never fails.
async fn alert_moderators(p: &AppState, urgent: bool) {
    let result: Result<()> = async {
        if !allowed(p, if urgent { "notice-alert-urgent" } else { "notice-alert" }, 1, NOTICE_ALERT_WINDOW).await? {
            return Ok(());
        }
        let (open, urgent_open): (i64, i64) = sqlx::query_as(
            r#"SELECT (SELECT count(*) FROM "Notice" WHERE "status" = 'OPEN'),
                      (SELECT count(*) FROM "Notice" WHERE "status" = 'OPEN' AND "reason" IN ('CHILD_SEXUAL_ABUSE', 'NON_CONSENSUAL_INTIMATE', 'TERRORISM'))"#,
        )
        .fetch_one(&p.pool)
        .await?;
        let alert = ReviewAlert {
            kind: "NOTICE_RECEIVED",
            section: ReviewSection::Notices,
            subject: Box::new(move |l| {
                let template = if urgent { "Urgent notices of illegal content to review: {n}" } else { "Notices of illegal content to review: {n}" };
                translate(l, template, &vars! { "n" => open })
            }),
            lines: Box::new(move |l| {
                vec![
                    Some(translate(l, "{n} notices of illegal content are waiting, {urgent} of them urgent.", &vars! { "n" => open, "urgent" => urgent_open })),
                    Some(t(l, "You get at most one such e-mail every 10 minutes.")),
                ]
            }),
        };
        mail::review_alerts::notify_review(p, &alert).await;
        Ok(())
    }
    .await;
    if let Err(e) = result {
        eprintln!("notice alert failed {e:?}");
    }
}

/* ---------- Statements of reasons (art. 17) ---------- */

/// What a statement says (`StatementInput`).
#[derive(Debug, Clone)]
pub struct StatementInput {
    pub user_id: String,
    /// REMOVED, RESTRICTED or ACCOUNT_SUSPENDED.
    pub decision: &'static str,
    /// photo, series, creator, message or user.
    pub target_type: String,
    pub target_id: String,
    pub target_label: String,
    pub ground: String,
    pub clause: String,
    pub facts: String,
    pub notice_id: Option<String>,
    pub effects: Effects,
}

/// A statement recorded in a decision's transaction, to e-mail once committed (`PendingStatement`).
#[derive(Debug, Clone)]
pub struct PendingStatement {
    pub id: String,
    token: String,
    to: String,
    locale: Locale,
    input: StatementInput,
}

/// `createStatementTx`: records the statement and journals SEND_STATEMENT. `None` for an account already deleted.
pub async fn create_statement_tx(conn: &mut PgConnection, admin_id: &str, s: StatementInput, now: NaiveDateTime) -> Result<Option<PendingStatement>> {
    let user: Option<(String, String, String, Option<NaiveDateTime>)> =
        sqlx::query_as(r#"SELECT "email", "username", "locale", "deletedAt" FROM "User" WHERE "id" = $1"#).bind(&s.user_id).fetch_optional(&mut *conn).await?;
    let Some((email, username, locale, None)) = user else { return Ok(None) };
    let token = new_token();
    let id = new_id();
    sqlx::query(
        r#"INSERT INTO "Statement" ("id", "userId", "noticeId", "decision", "targetType", "targetId", "targetLabel", "ground", "clause", "facts", "appealTokenHash", "createdById", "createdAt", "effects")
           VALUES ($1, $2, $3, $4::"DsaDecision", $5, $6, $7, $8::"DecisionGround", $9, $10, $11, $12, $13, $14::jsonb)"#,
    )
    .bind(&id)
    .bind(&s.user_id)
    .bind(&s.notice_id)
    .bind(s.decision)
    .bind(&s.target_type)
    .bind(&s.target_id)
    .bind(&s.target_label)
    .bind(&s.ground)
    .bind(&s.clause)
    .bind(&s.facts)
    .bind(sha256(&token))
    .bind(admin_id)
    .bind(now)
    .bind(serde_json::to_string(&s.effects).expect("serializable"))
    .execute(&mut *conn)
    .await?;
    log(conn, Some(admin_id), "SEND_STATEMENT", "user", &s.user_id, &username, Some(&format!("{}: {}", s.decision, s.target_label)), now).await?;
    Ok(Some(PendingStatement { id, token, to: email, locale: as_locale(Some(&locale)), input: s }))
}

/// `sendStatements`: e-mails statements recorded by a committed decision. A failure is logged, never returned.
pub async fn send_statements(p: &Platform, pending: Vec<Option<PendingStatement>>) {
    for s in pending.into_iter().flatten() {
        let info = StatementInfo {
            r#ref: s.id.clone(),
            decision: s.input.decision.to_string(),
            target: s.input.target_label.clone(),
            ground: s.input.ground.clone(),
            clause: s.input.clause.clone(),
            facts: s.input.facts.clone(),
            from_notice: s.input.notice_id.is_some(),
            appeal_link: appeal_link(p, "s", &s.id, &s.token),
        };
        if let Err(e) = mail::send_mail(p, dsa_email::statement(&s.to, &info, &mail::app_url(p), s.locale)).await {
            eprintln!("statement of reasons failed {e:?}");
        }
    }
}

/// `reportStatementTx`: statement for a decision taken on member reports. Ground = our terms. `facts` is what the
/// moderator wrote for the person (required: it is sent to them; the journal note never is), after a line naming the report
/// reasons (English labels, translated here with the clause into the member's language).
#[allow(clippy::too_many_arguments)]
pub async fn report_statement_tx(
    conn: &mut PgConnection,
    dsa_on: bool,
    admin_id: &str,
    user_id: &str,
    decision: &'static str,
    target: (&str, &str, &str),
    reasons: &[&str],
    clause: &str,
    facts: Option<&str>,
    effects: Effects,
    now: NaiveDateTime,
) -> Result<Option<PendingStatement>> {
    if !dsa_on {
        return Ok(None);
    }
    let written = note(facts, MAX_FACTS).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "Describe the facts for the person concerned: they receive them by e-mail."))?;
    let locale: Option<String> = sqlx::query_scalar(r#"SELECT "locale" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&mut *conn).await?;
    let l = as_locale(locale.as_deref());
    let mut unique: Vec<&str> = Vec::new();
    for r in reasons {
        if !unique.contains(r) {
            unique.push(r);
        }
    }
    let listed = unique.iter().map(|r| t(l, r)).collect::<Vec<_>>().join(", ");
    let lead = translate(l, "Reported by members ({reasons}) and reviewed by a moderator.", &vars! { "reasons" => listed });
    let facts = js_slice(&format!("{lead} {written}"), MAX_FACTS).to_string();
    let (target_type, target_id, target_label) = target;
    create_statement_tx(
        conn,
        admin_id,
        StatementInput {
            user_id: user_id.into(),
            decision,
            target_type: target_type.into(),
            target_id: target_id.into(),
            target_label: target_label.into(),
            ground: "TERMS".into(),
            clause: t(l, clause),
            facts,
            notice_id: None,
            effects,
        },
        now,
    )
    .await
}

/* ---------- Moderators: notices ---------- */

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Notifier {
    pub name: Option<String>,
    pub email: Option<String>,
    pub member: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoticeQueueItem {
    pub id: String,
    pub target_type: String,
    pub target_id: String,
    pub target_label: String,
    pub location: String,
    pub excerpt: Option<String>,
    pub reason: String,
    pub explanation: String,
    pub urgent: bool,
    pub notifier: Notifier,
    pub status: String,
    pub decision: Option<String>,
    pub decision_note: Option<String>,
    pub decisions: Vec<&'static str>,
    pub received_at: String,
    pub resolved_at: Option<String>,
    pub resolved_by: Option<String>,
    pub complaints: i64,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct NoticeRow {
    id: String,
    target_type: String,
    target_id: String,
    target_label: String,
    location: String,
    excerpt: Option<String>,
    reason: String,
    explanation: String,
    notifier_name: Option<String>,
    notifier_email: Option<String>,
    member: Option<String>,
    status: String,
    decision: Option<String>,
    decision_note: Option<String>,
    created_at: NaiveDateTime,
    resolved_at: Option<NaiveDateTime>,
    resolved_by: Option<String>,
    complaints: i64,
}

/// `listNotices`: `open` awaiting a decision (urgent first, then oldest), else decided (latest first).
pub async fn list_notices(p: &Platform, open_view: bool) -> Result<Vec<NoticeQueueItem>> {
    let (status, order) = if open_view { ("OPEN", r#"n."createdAt" ASC"#) } else { ("DECIDED", r#"n."resolvedAt" DESC"#) };
    let rows: Vec<NoticeRow> = sqlx::query_as(&format!(
        r#"SELECT n."id", n."targetType"::text AS "targetType", n."targetId", n."targetLabel", n."location", n."excerpt", n."reason"::text AS "reason", n."explanation",
                  n."notifierName", n."notifierEmail", u."username" AS "member", n."status"::text AS "status", n."decision"::text AS "decision", n."decisionNote",
                  n."createdAt", n."resolvedAt", r."username" AS "resolvedBy", (SELECT count(*) FROM "Complaint" k WHERE k."noticeId" = n."id") AS "complaints"
           FROM "Notice" n LEFT JOIN "User" u ON u."id" = n."notifierId" LEFT JOIN "User" r ON r."id" = n."resolvedById"
           WHERE n."status" = $1::"NoticeStatus" ORDER BY {order}, n."id" LIMIT 100"#
    ))
    .bind(status)
    .fetch_all(&p.pool)
    .await?;
    let mut items: Vec<NoticeQueueItem> = rows
        .into_iter()
        .map(|n| NoticeQueueItem {
            urgent: is_urgent(&n.reason),
            decisions: decisions_by_target(&n.target_type).to_vec(),
            notifier: Notifier { name: n.notifier_name, email: n.notifier_email, member: n.member },
            received_at: iso::format(&n.created_at),
            resolved_at: n.resolved_at.as_ref().map(iso::format),
            id: n.id,
            target_type: n.target_type,
            target_id: n.target_id,
            target_label: n.target_label,
            location: n.location,
            excerpt: n.excerpt,
            reason: n.reason,
            explanation: n.explanation,
            status: n.status,
            decision: n.decision,
            decision_note: n.decision_note,
            resolved_by: n.resolved_by,
            complaints: n.complaints,
        })
        .collect();
    if open_view {
        items.sort_by(|a, b| b.urgent.cmp(&a.urgent));
    }
    Ok(items)
}

/// A moderator's decision on a notice (`NoticeDecisionInput`).
#[derive(Debug, Clone, Default)]
pub struct NoticeDecisionInput {
    pub decision: String,
    pub ground: Option<String>,
    pub clause: Option<String>,
    pub facts: Option<String>,
    pub note: Option<String>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct NoticeToDecide {
    target_type: String,
    target_id: String,
    target_label: String,
    notifier_email: Option<String>,
    locale: String,
    status: String,
}

/// `ownerOf`: who published the reported content.
async fn owner_of(conn: &mut PgConnection, target_type: &str, id: &str) -> Result<Option<String>> {
    let sql = match target_type {
        "PHOTO" => r#"SELECT c."userId" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" JOIN "Creator" c ON c."id" = s."creatorId" WHERE p."id" = $1"#,
        "SERIES" => r#"SELECT c."userId" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" WHERE s."id" = $1"#,
        "CREATOR" => r#"SELECT "userId" FROM "Creator" WHERE "id" = $1"#,
        _ => r#"SELECT "senderId" FROM "Message" WHERE "id" = $1"#,
    };
    Ok(sqlx::query_scalar(sql).bind(id).fetch_optional(&mut *conn).await?)
}

/// `decideOnNotice`: see the TS doc. Any action needs a ground, the clause and the facts (the statement of reasons).
pub async fn decide_on_notice(p: &Platform, admin_id: &str, notice_id: &str, input: &NoticeDecisionInput) -> Result<()> {
    let notice: Option<NoticeToDecide> = sqlx::query_as(
        r#"SELECT "targetType"::text AS "targetType", "targetId", "targetLabel", "notifierEmail", "locale", "status"::text AS "status" FROM "Notice" WHERE "id" = $1"#,
    )
    .bind(notice_id)
    .fetch_optional(&p.pool)
    .await?;
    let notice = notice.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if notice.status != "OPEN" {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "This notice was already handled."));
    }
    let Some(&decision) = DSA_DECISIONS.iter().find(|d| **d == input.decision) else {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "This decision does not apply to this content."));
    };
    if !decisions_by_target(&notice.target_type).contains(&decision) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "This decision does not apply to this content."));
    }
    let acting = decision != "NO_ACTION";
    let clause = note(input.clause.as_deref(), MAX_CLAUSE);
    let facts = note(input.facts.as_deref(), MAX_FACTS);
    let raw_note = note(input.note.as_deref(), 300);
    let ground = input.ground.clone().filter(|g| DECISION_GROUNDS.contains(&g.as_str()));
    if acting && (ground.is_none() || clause.is_none() || facts.is_none()) {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Give the ground, the clause relied on and the facts: they are sent to the person concerned."));
    }
    let notifier_token = notice.notifier_email.as_ref().map(|_| new_token());
    let now = p.now();

    let mut tx = p.pool.begin().await?;
    let settled = sqlx::query(
        r#"UPDATE "Notice" SET "status" = 'DECIDED', "decision" = $2::"DsaDecision", "decisionNote" = $3, "resolvedById" = $4, "resolvedAt" = $5, "appealTokenHash" = $6
           WHERE "id" = $1 AND "status" = 'OPEN'"#,
    )
    .bind(notice_id)
    .bind(decision)
    .bind(facts.clone().or_else(|| raw_note.clone()))
    .bind(admin_id)
    .bind(now)
    .bind(notifier_token.as_deref().map(sha256))
    .execute(&mut *tx)
    .await?;
    if settled.rows_affected() == 0 {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "This notice was already handled."));
    }
    let journal = [Some(decision.to_string()), ground.clone(), clause.clone(), raw_note.clone()].into_iter().flatten().collect::<Vec<_>>().join(" · ");
    log(&mut tx, Some(admin_id), "DECIDE_NOTICE", "notice", notice_id, &notice.target_label, Some(&journal), now).await?;

    let mut pending = None;
    if acting {
        let owner = owner_of(&mut tx, &notice.target_type, &notice.target_id)
            .await?
            .ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "This content no longer exists: decide “No action”."))?;
        let act_note = raw_note.clone().unwrap_or_else(|| format!("Notice {notice_id}"));
        let mut target = (notice.target_type.to_lowercase(), notice.target_id.clone(), notice.target_label.clone());
        let mut effects = Effects::default();
        match (notice.target_type.as_str(), decision) {
            ("PHOTO", _) => {
                let hidden = sqlx::query(r#"UPDATE "Photo" SET "hiddenAt" = $2 WHERE "id" = $1 AND "hiddenAt" IS NULL"#).bind(&notice.target_id).bind(now).execute(&mut *tx).await?;
                if hidden.rows_affected() > 0 {
                    effects.photos.push(notice.target_id.clone());
                    log(&mut tx, Some(admin_id), "HIDE_PHOTO", "photo", &notice.target_id, &notice.target_label, Some(&act_note), now).await?;
                }
            }
            ("SERIES", "RESTRICTED") => effects.add_suspended(suspend_series_tx(&mut tx, admin_id, &notice.target_id, Some(&act_note), now).await?),
            ("CREATOR", "RESTRICTED") => {
                let live: Vec<String> = sqlx::query_scalar(r#"SELECT "id" FROM "Series" WHERE "creatorId" = $1 AND "status" IN ('LIVE', 'ARCHIVED') ORDER BY "id""#)
                    .bind(&notice.target_id)
                    .fetch_all(&mut *tx)
                    .await?;
                if live.is_empty() {
                    return Err(Error::msg(ErrorCode::INVALID_INPUT, "This creator has no published collection to restrict."));
                }
                for s in live {
                    effects.add_suspended(suspend_series_tx(&mut tx, admin_id, &s, Some(&act_note), now).await?);
                }
            }
            ("MESSAGE", "REMOVED") => {
                if message_held(&mut tx, &notice.target_id).await? {
                    return Err(Error::msg(ErrorCode::INVALID_INPUT, "This message is under a legal hold: it cannot be deleted."));
                }
                sqlx::query(r#"DELETE FROM "Message" WHERE "id" = $1"#).bind(&notice.target_id).execute(&mut *tx).await?;
                effects.message_deleted = true;
            }
            _ => {}
        }
        if decision == "ACCOUNT_SUSPENDED" {
            effects.add_ban(ban_user_tx(&mut tx, admin_id, &owner, Some(&act_note), now).await?);
            let username: String = sqlx::query_scalar(r#"SELECT "username" FROM "User" WHERE "id" = $1"#).bind(&owner).fetch_one(&mut *tx).await?;
            target = ("user".into(), owner.clone(), format!("@{username} ({})", notice.target_label));
        }
        pending = create_statement_tx(
            &mut tx,
            admin_id,
            StatementInput {
                user_id: owner,
                decision,
                target_type: target.0,
                target_id: target.1,
                target_label: target.2,
                ground: ground.expect("checked"),
                clause: clause.expect("checked"),
                facts: facts.expect("checked"),
                notice_id: Some(notice_id.to_string()),
                effects,
            },
            now,
        )
        .await?;
    }
    tx.commit().await?;

    send_statements(p, vec![pending]).await;
    if let (Some(to), Some(token)) = (&notice.notifier_email, &notifier_token) {
        let info = NoticeDecisionInfo { r#ref: notice_id.into(), target: notice.target_label.clone(), decision: decision.into(), appeal_link: appeal_link(p, "n", notice_id, token) };
        if let Err(e) = mail::send_mail(p, dsa_email::notice_decided(to, &info, &mail::app_url(p), as_locale(Some(&notice.locale)))).await {
            eprintln!("notice decision e-mail failed {e:?}");
        }
    }
    Ok(())
}

/* ---------- Internal complaints (art. 20) ---------- */

#[derive(Debug, Clone, Serialize)]
pub struct ComplaintReceipt {
    pub id: String,
}

/// `submitComplaint`: `kind` is `s` (statement: the person affected) or `n` (notice: the notifier), with the e-mail's token.
pub async fn submit_complaint(p: &AppState, kind: &str, id: &str, token: &str, body: &str, ip: &str) -> Result<ComplaintReceipt> {
    let body = note(Some(body), MAX_COMPLAINT).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "Explain why you contest this decision."))?;
    rate_limit(p, &format!("complaint:{ip}"), COMPLAINTS_PER_HOUR, HOUR).await?;
    let invalid = || Error::msg(ErrorCode::INVALID_TOKEN, "This link is invalid or has expired.");
    let hash = sha256(token);
    let by_statement = kind == "s";
    let decided: Option<(String, Option<NaiveDateTime>)> = if by_statement {
        sqlx::query_as(r#"SELECT "targetLabel", "createdAt" FROM "Statement" WHERE "id" = $1 AND "appealTokenHash" = $2"#).bind(id).bind(&hash).fetch_optional(&p.pool).await?
    } else {
        sqlx::query_as(r#"SELECT "targetLabel", "resolvedAt" FROM "Notice" WHERE "id" = $1 AND "appealTokenHash" = $2 AND "status" = 'DECIDED'"#)
            .bind(id)
            .bind(&hash)
            .fetch_optional(&p.pool)
            .await?
    };
    let (label, at) = decided.ok_or_else(invalid)?;
    let at = at.ok_or_else(invalid)?;
    let now = p.now();
    if (now - at).num_milliseconds() > COMPLAINT_WINDOW_DAYS * 86_400_000 {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "The 6-month period to contest this decision is over."));
    }
    let column = if by_statement { "statementId" } else { "noticeId" };
    let exists: Option<String> = sqlx::query_scalar(&format!(r#"SELECT "id" FROM "Complaint" WHERE "{column}" = $1 LIMIT 1"#)).bind(id).fetch_optional(&p.pool).await?;
    if exists.is_some() {
        return Err(Error::msg(ErrorCode::ALREADY_REPORTED, "You already contested this decision."));
    }
    let complaint_id = new_id();
    let mut tx = p.pool.begin().await?;
    // The unique index settles two complaints sent at once.
    let inserted = sqlx::query(&format!(r#"INSERT INTO "Complaint" ("id", "{column}", "body", "createdAt") VALUES ($1, $2, $3, $4)"#))
        .bind(&complaint_id)
        .bind(id)
        .bind(&body)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Error::from);
    if let Err(e) = inserted {
        if e.is_unique_violation() {
            return Err(Error::msg(ErrorCode::ALREADY_REPORTED, "You already contested this decision."));
        }
        return Err(e);
    }
    log(&mut tx, None, "RECEIVE_COMPLAINT", "complaint", &complaint_id, &label, Some(if by_statement { "By the person affected" } else { "By the notifier" }), now).await?;
    tx.commit().await?;

    let (subject_label, line_label, quoted) = (label.clone(), label, format!("« {body} »"));
    spawn_notify_review(
        p,
        ReviewAlert {
            kind: "COMPLAINT_RECEIVED",
            section: ReviewSection::Complaints,
            subject: Box::new(move |l| translate(l, "Complaint against a moderation decision: {target}", &vars! { "target" => &subject_label })),
            lines: Box::new(move |l| {
                let template = if by_statement { "The person affected by a decision about {target} contests it." } else { "The notifier contests the decision about {target}." };
                vec![Some(translate(l, template, &vars! { "target" => &line_label })), Some(quoted.clone())]
            }),
        },
    );
    Ok(ComplaintReceipt { id: complaint_id })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComplaintQueueItem {
    pub id: String,
    /// `affected` or `notifier`.
    pub by: &'static str,
    pub body: String,
    pub status: String,
    pub outcome_note: Option<String>,
    pub received_at: String,
    pub resolved_at: Option<String>,
    pub resolved_by: Option<String>,
    pub r#ref: String,
    pub decision: Option<String>,
    pub target_label: String,
    pub ground: Option<String>,
    pub clause: Option<String>,
    pub facts: Option<String>,
    pub complainant: Option<String>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ComplaintRow {
    id: String,
    body: String,
    status: String,
    outcome_note: Option<String>,
    created_at: NaiveDateTime,
    resolved_at: Option<NaiveDateTime>,
    resolved_by: Option<String>,
    statement_id: Option<String>,
    s_decision: Option<String>,
    s_label: Option<String>,
    ground: Option<String>,
    clause: Option<String>,
    facts: Option<String>,
    username: Option<String>,
    notice_id: Option<String>,
    n_decision: Option<String>,
    n_label: Option<String>,
    n_note: Option<String>,
    notifier_name: Option<String>,
}

/// `listComplaints`: `open` oldest first, else latest decided first, with the decision contested.
pub async fn list_complaints(p: &Platform, open_view: bool) -> Result<Vec<ComplaintQueueItem>> {
    let (filter, order) = if open_view { (r#"k."status" = 'OPEN'"#, r#"k."createdAt" ASC"#) } else { (r#"k."status" <> 'OPEN'"#, r#"k."resolvedAt" DESC"#) };
    let rows: Vec<ComplaintRow> = sqlx::query_as(&format!(
        r#"SELECT k."id", k."body", k."status"::text AS "status", k."outcomeNote", k."createdAt", k."resolvedAt", r."username" AS "resolvedBy",
                  s."id" AS "statementId", s."decision"::text AS "sDecision", s."targetLabel" AS "sLabel", s."ground"::text AS "ground", s."clause", s."facts", u."username",
                  n."id" AS "noticeId", n."decision"::text AS "nDecision", n."targetLabel" AS "nLabel", n."decisionNote" AS "nNote", n."notifierName"
           FROM "Complaint" k LEFT JOIN "Statement" s ON s."id" = k."statementId" LEFT JOIN "User" u ON u."id" = s."userId"
                LEFT JOIN "Notice" n ON n."id" = k."noticeId" LEFT JOIN "User" r ON r."id" = k."resolvedById"
           WHERE {filter} ORDER BY {order}, k."id" LIMIT 100"#
    ))
    .fetch_all(&p.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|c| {
            let affected = c.statement_id.is_some();
            ComplaintQueueItem {
                by: if affected { "affected" } else { "notifier" },
                received_at: iso::format(&c.created_at),
                resolved_at: c.resolved_at.as_ref().map(iso::format),
                r#ref: c.statement_id.clone().or(c.notice_id.clone()).unwrap_or_default(),
                decision: c.s_decision.or(c.n_decision),
                target_label: c.s_label.or(c.n_label).unwrap_or_default(),
                ground: c.ground,
                clause: c.clause,
                facts: c.facts.or(c.n_note),
                complainant: if affected { c.username.map(|u| format!("@{u}")) } else { c.notifier_name },
                id: c.id,
                body: c.body,
                status: c.status,
                outcome_note: c.outcome_note,
                resolved_by: c.resolved_by,
            }
        })
        .collect())
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ComplaintToDecide {
    statement_id: Option<String>,
    user_id: Option<String>,
    created_at: Option<NaiveDateTime>,
    effects: Option<String>,
    s_label: Option<String>,
    email: Option<String>,
    user_locale: Option<String>,
    deleted_at: Option<NaiveDateTime>,
    notice_id: Option<String>,
    n_label: Option<String>,
    notifier_email: Option<String>,
    notice_locale: Option<String>,
}

/// `decideOnComplaint`: UPHELD or REVERSED. A reversal undoes what the contested decision itself changed, where no later
/// decision changed it again. Returns `restored`: false when a reversal could not undo everything (the moderator is told,
/// and the complainant reads the PARTIAL wording).
pub async fn decide_on_complaint(p: &Platform, admin_id: &str, complaint_id: &str, outcome: &str, raw_note: &str) -> Result<bool> {
    let note_text = note(Some(raw_note), MAX_FACTS).ok_or_else(|| Error::msg(ErrorCode::INVALID_INPUT, "Explain the outcome: it is sent to the person who complained."))?;
    let c: Option<ComplaintToDecide> = sqlx::query_as(
        r#"SELECT s."id" AS "statementId", s."userId", s."createdAt", s."effects"::text AS "effects", s."targetLabel" AS "sLabel",
                  u."email", u."locale" AS "userLocale", u."deletedAt", n."id" AS "noticeId", n."targetLabel" AS "nLabel", n."notifierEmail", n."locale" AS "noticeLocale"
           FROM "Complaint" k LEFT JOIN "Statement" s ON s."id" = k."statementId" LEFT JOIN "User" u ON u."id" = s."userId" LEFT JOIN "Notice" n ON n."id" = k."noticeId"
           WHERE k."id" = $1"#,
    )
    .bind(complaint_id)
    .fetch_optional(&p.pool)
    .await?;
    let c = c.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let label = c.s_label.clone().or(c.n_label.clone()).unwrap_or_default();
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    let settled = sqlx::query(
        r#"UPDATE "Complaint" SET "status" = $2::"ComplaintStatus", "outcomeNote" = $3, "resolvedById" = $4, "resolvedAt" = $5 WHERE "id" = $1 AND "status" = 'OPEN'"#,
    )
    .bind(complaint_id)
    .bind(outcome)
    .bind(&note_text)
    .bind(admin_id)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if settled.rows_affected() == 0 {
        return Err(Error::msg(ErrorCode::NOT_FOUND, "This complaint was already handled."));
    }
    let mut restored = true;
    if outcome == "REVERSED" {
        if let (Some(user_id), Some(created_at)) = (&c.user_id, &c.created_at) {
            // Made before effects were recorded (`{}`): what it changed is unknown, nothing is undone automatically (PARTIAL).
            let raw: serde_json::Value = c.effects.as_deref().and_then(|e| serde_json::from_str(e).ok()).unwrap_or(serde_json::Value::Null);
            restored = match raw.as_object() {
                Some(o) if !o.is_empty() => {
                    let effects: Effects = serde_json::from_value(raw.clone()).unwrap_or_default();
                    reverse_tx(&mut tx, admin_id, user_id, *created_at, &effects, &note_text, now).await?
                }
                _ => false,
            };
        }
    }
    let journal = format!("{outcome}{} · {note_text}", if restored { "" } else { " (partly restored)" });
    log(&mut tx, Some(admin_id), "DECIDE_COMPLAINT", "complaint", complaint_id, &label, Some(&journal), now).await?;
    tx.commit().await?;

    let (to, locale) = if c.statement_id.is_some() {
        (if c.deleted_at.is_some() { None } else { c.email.clone() }, c.user_locale.clone())
    } else {
        (c.notifier_email.clone(), c.notice_locale.clone())
    };
    let wording = if outcome == "UPHELD" { "UPHELD" } else if restored { "REVERSED" } else { "PARTIAL" };
    if let Some(to) = to {
        let info = ComplaintOutcome { r#ref: c.statement_id.clone().or(c.notice_id.clone()).unwrap_or_default(), outcome: wording.into(), note: note_text };
        if let Err(e) = mail::send_mail(p, dsa_email::complaint_decided(&to, &info, &mail::app_url(p), as_locale(locale.as_deref()))).await {
            eprintln!("complaint outcome e-mail failed {e:?}");
        }
    }
    Ok(outcome == "UPHELD" || restored)
}

/// Was `action` on `target_id` journaled after `since` (another decision)?
async fn later(conn: &mut PgConnection, action: &str, target_id: &str, since: NaiveDateTime) -> Result<bool> {
    let n: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = $1::"ModerationActionType" AND "targetId" = $2 AND "createdAt" > $3"#)
        .bind(action)
        .bind(target_id)
        .bind(since)
        .fetch_one(&mut *conn)
        .await?;
    Ok(n > 0)
}

/// `reverseTx`: undoes, as far as it is still this decision's doing, what a statement's decision changed. True when
/// everything was restored.
async fn reverse_tx(conn: &mut PgConnection, admin_id: &str, user_id: &str, created_at: NaiveDateTime, e: &Effects, note_text: &str, now: NaiveDateTime) -> Result<bool> {
    let since = created_at + chrono::Duration::milliseconds(SAME_DECISION_MS);
    let mut complete = !e.message_deleted;
    // Evidence under a legal hold, or content under an emergency takedown, is never restored by a complaint.

    let mut ban_lifted = false;
    if e.banned {
        let u: Option<(String, Option<NaiveDateTime>)> = sqlx::query_as(r#"SELECT "username", "bannedAt" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_optional(&mut *conn).await?;
        match u {
            Some((username, Some(banned_at))) => {
                let same_ban = (banned_at - created_at).num_milliseconds().abs() <= SAME_DECISION_MS;
                if same_ban && !later(conn, "BAN_USER", user_id, since).await? && !is_user_held(conn, user_id).await? && !under_takedown(conn, "user", user_id).await? {
                    sqlx::query(r#"UPDATE "User" SET "bannedAt" = NULL, "banReason" = NULL WHERE "id" = $1"#).bind(user_id).execute(&mut *conn).await?;
                    log(conn, Some(admin_id), "UNBAN_USER", "user", user_id, &username, Some(note_text), now).await?;
                    ban_lifted = true;
                } else {
                    complete = false;
                }
            }
            // Already lifted by someone else.
            _ => ban_lifted = true,
        }
    }
    if e.creator_id.is_some() || !e.cases.is_empty() {
        if !e.banned || ban_lifted {
            if let Some(creator_id) = &e.creator_id {
                sqlx::query(r#"UPDATE "Creator" SET "active" = true WHERE "id" = $1 AND NOT "active""#).bind(creator_id).execute(&mut *conn).await?;
            }
            if !e.cases.is_empty() {
                sqlx::query(r#"UPDATE "Case" SET "active" = true WHERE "id" = ANY($1) AND NOT "active""#).bind(&e.cases).execute(&mut *conn).await?;
            }
        } else {
            complete = false;
        }
    }
    for x in &e.series {
        let s: Option<(String, String, Option<NaiveDateTime>)> = sqlx::query_as(
            r#"SELECT s."title", s."status"::text, u."bannedAt" FROM "Series" s JOIN "Creator" c ON c."id" = s."creatorId" JOIN "User" u ON u."id" = c."userId" WHERE s."id" = $1"#,
        )
        .bind(&x.id)
        .fetch_optional(&mut *conn)
        .await?;
        let Some((title, status, banned_at)) = s else { continue };
        if status != "SUSPENDED" {
            continue;
        }
        if banned_at.is_some() || later(conn, "SUSPEND_SERIES", &x.id, since).await? || is_series_held(conn, &x.id).await? || under_takedown(conn, "series", &x.id).await? {
            complete = false;
            continue;
        }
        sqlx::query(r#"UPDATE "Series" SET "status" = $2::"SeriesStatus" WHERE "id" = $1"#).bind(&x.id).bind(&x.prev).execute(&mut *conn).await?;
        log(conn, Some(admin_id), "RESTORE_SERIES", "series", &x.id, &title, Some(note_text), now).await?;
    }
    for id in &e.photos {
        let ph: Option<(i32, String, Option<NaiveDateTime>, String)> = sqlx::query_as(
            r#"SELECT p."number", p."title", p."hiddenAt", s."title" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE p."id" = $1"#,
        )
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
        let Some((number, title, Some(_), series)) = ph else { continue };
        if later(conn, "HIDE_PHOTO", id, since).await? || is_photo_held(conn, id).await? || under_takedown(conn, "photo", id).await? {
            complete = false;
            continue;
        }
        sqlx::query(r#"UPDATE "Photo" SET "hiddenAt" = NULL WHERE "id" = $1"#).bind(id).execute(&mut *conn).await?;
        log(conn, Some(admin_id), "RESTORE_PHOTO", "photo", id, &format!("#{number} {title} ({series})"), Some(note_text), now).await?;
    }
    Ok(complete)
}

/// `dsaCounts`: open notices and complaints (admin overview).
pub async fn dsa_counts(p: &Platform) -> Result<HashMap<&'static str, i64>> {
    let (notices, complaints): (i64, i64) =
        sqlx::query_as(r#"SELECT (SELECT count(*) FROM "Notice" WHERE "status" = 'OPEN'), (SELECT count(*) FROM "Complaint" WHERE "status" = 'OPEN')"#).fetch_one(&p.pool).await?;
    Ok(HashMap::from([("openNotices", notices), ("openComplaints", complaints)]))
}
