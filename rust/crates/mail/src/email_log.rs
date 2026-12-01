//! The email log of the admin panel (`src/server/email-log.ts`): who received which email, never its body.

use std::collections::HashMap;

use chrono::NaiveDateTime;
use platform::db::new_id;
use platform::text::{js_slice, js_trim};
use platform::time::iso;
use platform::{Platform, Result};
use serde::Serialize;

/// How long a sent email stays in the log (also purged by the daily retention job).
pub const EMAIL_LOG_DAYS: i64 = platform::retention::Period::EmailLog.days();
const PAGE: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum EmailStatus {
    Sent,
    Failed,
}

impl EmailStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sent => "SENT",
            Self::Failed => "FAILED",
        }
    }
}

#[derive(Debug, Clone)]
pub struct EmailEntry {
    pub to: String,
    pub kind: String,
    pub subject: String,
    pub status: EmailStatus,
    pub error: Option<String>,
}

/// `recordEmail`: records one send attempt. Never fails: a broken log must not stop an email (or its caller).
/// The address is trimmed and lowercased, the subject cut at 300 characters, the error at 500.
pub async fn record_email(p: &Platform, entry: EmailEntry) {
    let res = sqlx::query(
        r#"INSERT INTO "EmailLog" ("id", "to", "kind", "subject", "status", "error", "createdAt")
           VALUES ($1, $2, $3, $4, $5::"EmailStatus", $6, $7)"#,
    )
    .bind(new_id())
    .bind(js_trim(&entry.to).to_lowercase())
    .bind(&entry.kind)
    .bind(js_slice(&entry.subject, 300))
    .bind(entry.status.as_str())
    .bind(entry.error.as_deref().map(|e| js_slice(e, 500)))
    .bind(p.now())
    .execute(&p.pool)
    .await;
    if let Err(e) = res {
        eprintln!("[email log] {e}");
    }
}

#[derive(Debug, Clone, Default)]
pub struct EmailLogFilter {
    pub q: Option<String>,
    /// SENT or FAILED.
    pub status: Option<EmailStatus>,
    /// ISO date: only emails before it (next page).
    pub before: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailLogRow {
    pub id: String,
    pub to: String,
    pub username: Option<String>,
    pub kind: String,
    pub subject: String,
    pub status: String,
    pub error: Option<String>,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Last7Days {
    pub sent: i64,
    pub failed: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailLogPage {
    pub emails: Vec<EmailLogRow>,
    pub more: bool,
    pub last7_days: Last7Days,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct Row {
    id: String,
    to: String,
    kind: String,
    subject: String,
    status: String,
    error: Option<String>,
    created_at: NaiveDateTime,
}

/// `listEmailLog`: the latest emails, newest first (100 per page), filtered by recipient (address or username) and
/// status. Rows older than `EMAIL_LOG_DAYS` are dropped on the way.
///
/// Like Prisma's `contains`, the search text is put between `%` without escaping `%` or `_`.
pub async fn list_email_log(p: &Platform, filter: EmailLogFilter) -> Result<EmailLogPage> {
    let now = p.now();
    sqlx::query(r#"DELETE FROM "EmailLog" WHERE "createdAt" < $1"#)
        .bind(now - chrono::Duration::days(EMAIL_LOG_DAYS))
        .execute(&p.pool)
        .await?;
    let q = filter.q.as_deref().map(|q| js_slice(js_trim(q), 100).to_string()).unwrap_or_default();
    // (match by address, addresses of the matching usernames)
    let to_filter: Option<(String, Vec<String>)> = if q.is_empty() {
        None
    } else {
        let emails: Vec<String> = sqlx::query_scalar(
            r#"SELECT "email" FROM "User" WHERE "username" ILIKE ('%' || $1 || '%') ORDER BY "id" ASC LIMIT 50"#,
        )
        .bind(&q)
        .fetch_all(&p.pool)
        .await?;
        Some((q.to_lowercase(), emails.into_iter().map(|e| e.to_lowercase()).collect()))
    };
    let before = filter.before.as_deref().filter(|b| !b.is_empty()).and_then(iso::parse);

    let mut sql = String::from(
        r#"SELECT "id", "to", "kind", "subject", "status"::text AS "status", "error", "createdAt" FROM "EmailLog" WHERE true"#,
    );
    if to_filter.is_some() {
        sql.push_str(r#" AND ("to" LIKE ('%' || $1 || '%') OR "to" = ANY($2))"#);
    }
    if filter.status.is_some() {
        sql.push_str(r#" AND "status" = $3::"EmailStatus""#);
    }
    if before.is_some() {
        sql.push_str(r#" AND "createdAt" < $4"#);
    }
    sql.push_str(r#" ORDER BY "createdAt" DESC LIMIT $5"#);
    let (contains, addresses) = to_filter.unwrap_or_default();
    let rows: Vec<Row> = sqlx::query_as(&sql)
        .bind(contains)
        .bind(addresses)
        .bind(filter.status.map(|s| s.as_str()).unwrap_or("SENT"))
        .bind(before)
        .bind((PAGE + 1) as i64)
        .fetch_all(&p.pool)
        .await?;
    let more = rows.len() > PAGE;
    let page: Vec<Row> = rows.into_iter().take(PAGE).collect();

    let mut recipients: Vec<String> = page.iter().map(|r| r.to.clone()).collect();
    recipients.sort();
    recipients.dedup();
    let owners: Vec<(String, String)> = sqlx::query_as(
        r#"SELECT "email", "username" FROM "User" WHERE LOWER("email") = ANY(SELECT LOWER(x) FROM unnest($1::text[]) AS x)"#,
    )
    .bind(&recipients)
    .fetch_all(&p.pool)
    .await?;
    let usernames: HashMap<String, String> = owners.into_iter().map(|(email, username)| (email.to_lowercase(), username)).collect();

    let week_ago = now - chrono::Duration::days(7);
    let count = |status: &'static str| {
        sqlx::query_scalar::<_, i64>(r#"SELECT count(*) FROM "EmailLog" WHERE "status" = $1::"EmailStatus" AND "createdAt" > $2"#)
            .bind(status)
            .bind(week_ago)
            .fetch_one(&p.pool)
    };
    let (sent, failed) = (count("SENT").await?, count("FAILED").await?);

    Ok(EmailLogPage {
        emails: page
            .into_iter()
            .map(|r| EmailLogRow {
                username: usernames.get(&r.to).cloned(),
                id: r.id,
                to: r.to,
                kind: r.kind,
                subject: r.subject,
                status: r.status,
                error: r.error,
                created_at: r.created_at,
            })
            .collect(),
        more,
        last7_days: Last7Days { sent, failed },
    })
}
