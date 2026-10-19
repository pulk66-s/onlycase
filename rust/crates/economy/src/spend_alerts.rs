//! Spending alerts (`src/server/spend-alerts.ts`): after a payment, an email when the weekly spending crosses an alert
//! level (80 % of the limit, limit reached, or a high amount without any limit). Each level is sent at most once per 7
//! days, and only to members who keep alerts on.

use chrono::NaiveDateTime;
use mail::mails::SpendAlertLevel;
use platform::db::new_id;
use platform::error::Result;
use platform::Platform;

use crate::limit::apply_due_limit;
use crate::purchases::weekly_spend_cents;
use crate::spend_alert::spend_alert_level;

const REPEAT_AFTER: chrono::Duration = chrono::Duration::days(7);

fn mail_level(level: &str) -> SpendAlertLevel {
    match level {
        "NEAR_LIMIT" => SpendAlertLevel::NearLimit,
        "LIMIT_REACHED" => SpendAlertLevel::LimitReached,
        _ => SpendAlertLevel::HighSpend,
    }
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct Recipient {
    email: String,
    locale: String,
    weekly_spend_limit_cents: Option<i32>,
    spend_alert_emails: bool,
    deleted_at: Option<NaiveDateTime>,
}

/// `checkSpendAlert`: records the alert and emails it, unless the member is gone, turned alerts off, isn't at any level,
/// or already got this level within the last 7 days.
pub async fn check_spend_alert(p: &Platform, user_id: &str) -> Result<()> {
    let now = p.now();
    let mut conn = p.pool.acquire().await?;
    apply_due_limit(&mut conn, user_id, now).await?;
    let user: Option<Recipient> =
        sqlx::query_as(r#"SELECT "email", "locale", "weeklySpendLimitCents", "spendAlertEmails", "deletedAt" FROM "User" WHERE "id" = $1"#)
            .bind(user_id)
            .fetch_optional(&mut *conn)
            .await?;
    let Some(user) = user.filter(|u| u.deleted_at.is_none() && u.spend_alert_emails) else { return Ok(()) };
    let spent = weekly_spend_cents(&mut conn, user_id, now).await?;
    let limit = user.weekly_spend_limit_cents.map(i64::from);
    let Some(level) = spend_alert_level(spent, limit) else { return Ok(()) };
    let recent: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "SpendAlert" WHERE "userId" = $1 AND "level" = $2 AND "createdAt" >= $3"#)
        .bind(user_id)
        .bind(level)
        .bind(now - REPEAT_AFTER)
        .fetch_one(&mut *conn)
        .await?;
    if recent > 0 {
        return Ok(());
    }
    sqlx::query(r#"INSERT INTO "SpendAlert" ("id", "userId", "level", "createdAt") VALUES ($1, $2, $3, $4)"#)
        .bind(new_id())
        .bind(user_id)
        .bind(level)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    drop(conn);
    let locale = platform::i18n::as_locale(Some(&user.locale));
    mail::send_mail(p, mail::mails::spend_alert(p, &user.email, mail_level(level), spent, limit, locale)).await
}

/// `setSpendAlertEmails` (`src/server/profile.ts`): turns the alert emails on or off (`PUT /api/me/alerts`).
pub async fn set_spend_alert_emails(p: &Platform, user_id: &str, enabled: bool) -> Result<()> {
    let done = sqlx::query(r#"UPDATE "User" SET "spendAlertEmails" = $2 WHERE "id" = $1"#).bind(user_id).bind(enabled).execute(&p.pool).await?;
    if done.rows_affected() == 0 {
        return Err(platform::Error::internal("No User found"));
    }
    Ok(())
}
