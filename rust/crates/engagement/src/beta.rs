//! Beta feedback (`src/server/beta.ts`). The closed-beta access requests and invitations live in the identity service.

use chrono::NaiveDateTime;
use platform::db::new_id;
use platform::text::{js_len, js_trim};
use platform::i18n::translate;
use platform::time::iso;
use platform::{vars, Error, ErrorCode, Platform, Result};
use serde::Serialize;

use crate::beta_score::feedback_points;
use crate::util::slice_or_null;

pub const MAX_FEEDBACK: usize = 2000;
pub const FEEDBACK_KINDS: [&str; 3] = ["BUG", "IDEA", "OTHER"];
pub const FEEDBACK_STATUSES: [&str; 2] = ["OPEN", "RESOLVED"];

#[derive(Debug, Clone, Default)]
pub struct FeedbackInput<'a> {
    pub kind: &'a str,
    pub message: &'a str,
    pub page: Option<&'a str>,
    pub user_agent: Option<&'a str>,
}

/// `sendFeedback`: the message is trimmed; the page and the browser are cut (200 / 300 characters).
pub async fn send_feedback(p: &platform::AppState, user_id: &str, input: FeedbackInput<'_>) -> Result<()> {
    let message = js_trim(input.message);
    if message.is_empty() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "Describe the problem or the idea."));
    }
    if js_len(message) > MAX_FEEDBACK {
        return Err(Error::with_vars(ErrorCode::INVALID_INPUT, "At most {max} characters.", vars! { "max" => MAX_FEEDBACK }));
    }
    let (page, user_agent) = (slice_or_null(input.page, 200), slice_or_null(input.user_agent, 300));
    sqlx::query(
        r#"INSERT INTO "Feedback" ("id", "userId", "kind", "message", "page", "userAgent", "createdAt") VALUES ($1, $2, $3::"FeedbackKind", $4, $5, $6, $7)"#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(input.kind)
    .bind(message)
    .bind(&page)
    .bind(&user_agent)
    .bind(p.now())
    .execute(&p.pool)
    .await?;
    let username: String = sqlx::query_scalar(r#"SELECT "username" FROM "User" WHERE "id" = $1"#).bind(user_id).fetch_one(&p.pool).await?;
    let (kind, message) = (input.kind.to_string(), message.to_string());
    mail::review_alerts::spawn_notify_review(
        p,
        mail::review_alerts::ReviewAlert {
            kind: "FEEDBACK_RECEIVED",
            section: mail::review_alerts::ReviewSection::Feedback,
            subject: Box::new(move |l| {
                let template = match kind.as_str() {
                    "BUG" => "Bug report from @{user}",
                    "IDEA" => "Idea from @{user}",
                    _ => "Feedback from @{user}",
                };
                translate(l, template, &vars! { "user" => &username })
            }),
            lines: Box::new(move |l| {
                vec![
                    Some(format!("« {message} »")),
                    Some(String::new()),
                    page.as_ref().map(|page| translate(l, "Page: {page}", &vars! { "page" => page })),
                    user_agent.as_ref().map(|ua| translate(l, "Browser: {ua}", &vars! { "ua" => ua })),
                ]
            }),
        },
    );
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackRow {
    pub id: String,
    pub kind: String,
    pub message: String,
    pub page: Option<String>,
    pub user_agent: Option<String>,
    pub status: String,
    pub from: String,
    pub email: String,
    pub created_at: String,
    pub resolved_at: Option<String>,
    pub resolved_by: Option<String>,
    pub points: i32,
}

/// `listFeedback(status)`: oldest first while open, newest first once handled; at most 100.
pub async fn list_feedback(p: &Platform, status: &str) -> Result<Vec<FeedbackRow>> {
    let order = if status == "OPEN" { "ASC" } else { "DESC" };
    #[allow(clippy::type_complexity)]
    let rows: Vec<(String, String, String, Option<String>, Option<String>, String, String, String, NaiveDateTime, Option<NaiveDateTime>, Option<String>)> = sqlx::query_as(&format!(
        r#"SELECT f."id", f."kind"::text, f."message", f."page", f."userAgent", f."status"::text, u."username", u."email", f."createdAt", f."resolvedAt", r."username"
           FROM "Feedback" f JOIN "User" u ON u."id" = f."userId" LEFT JOIN "User" r ON r."id" = f."resolvedById"
           WHERE f."status" = $1::"FeedbackStatus" ORDER BY f."createdAt" {order} LIMIT 100"#
    ))
    .bind(status)
    .fetch_all(&p.pool)
    .await?;
    let points = feedback_points(p, &rows.iter().map(|r| r.0.clone()).collect::<Vec<_>>()).await?;
    Ok(rows
        .into_iter()
        .map(|(id, kind, message, page, user_agent, status, from, email, created, resolved, by)| FeedbackRow {
            points: points.get(&id).copied().unwrap_or(0),
            id,
            kind,
            message,
            page,
            user_agent,
            status,
            from,
            email,
            created_at: iso::format(&created),
            resolved_at: resolved.map(|r| iso::format(&r)),
            resolved_by: by,
        })
        .collect())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyFeedbackRow {
    pub id: String,
    pub kind: String,
    pub message: String,
    pub status: String,
    pub created_at: String,
    pub resolved_at: Option<String>,
    pub points: i32,
}

/// `listMyFeedback`: the member's own reports, newest first, with whether they were handled and the points earned.
pub async fn list_my_feedback(p: &Platform, user_id: &str) -> Result<Vec<MyFeedbackRow>> {
    let rows: Vec<(String, String, String, String, NaiveDateTime, Option<NaiveDateTime>)> = sqlx::query_as(
        r#"SELECT "id", "kind"::text, "message", "status"::text, "createdAt", "resolvedAt" FROM "Feedback" WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 100"#,
    )
    .bind(user_id)
    .fetch_all(&p.pool)
    .await?;
    let points = feedback_points(p, &rows.iter().map(|r| r.0.clone()).collect::<Vec<_>>()).await?;
    Ok(rows
        .into_iter()
        .map(|(id, kind, message, status, created, resolved)| MyFeedbackRow {
            points: points.get(&id).copied().unwrap_or(0),
            id,
            kind,
            message,
            status,
            created_at: iso::format(&created),
            resolved_at: resolved.map(|r| iso::format(&r)),
        })
        .collect())
}

/// `setFeedbackStatus`: marks feedback as handled (by whom, when), or reopens it.
pub async fn set_feedback_status(p: &Platform, admin_id: &str, id: &str, status: &str) -> Result<()> {
    let done = if status == "RESOLVED" {
        sqlx::query(r#"UPDATE "Feedback" SET "status" = 'RESOLVED', "resolvedAt" = $2, "resolvedById" = $3 WHERE "id" = $1"#).bind(id).bind(p.now()).bind(admin_id).execute(&p.pool).await?
    } else {
        sqlx::query(r#"UPDATE "Feedback" SET "status" = $2::"FeedbackStatus", "resolvedAt" = NULL, "resolvedById" = NULL WHERE "id" = $1"#).bind(id).bind(status).execute(&p.pool).await?
    };
    if done.rows_affected() != 1 {
        return Err(Error::app(ErrorCode::NOT_FOUND));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BetaCounts {
    pub access_requests: i64,
    pub feedback: i64,
}

/// `betaCounts`: badges of the admin panel.
pub async fn beta_counts(p: &Platform) -> Result<BetaCounts> {
    let access_requests: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "AccessRequest" WHERE "status" = 'PENDING'"#).fetch_one(&p.pool).await?;
    let feedback: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Feedback" WHERE "status" = 'OPEN'"#).fetch_one(&p.pool).await?;
    Ok(BetaCounts { access_requests, feedback })
}
