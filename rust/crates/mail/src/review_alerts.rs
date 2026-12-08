//! Emails to the moderators about something new to review (`src/server/review-alerts.ts`): beta feedback, photo,
//! collection and message reports, collections or photos submitted for review, test budget requests, storage quotas.

use std::sync::Arc;

use platform::{Locale, Platform};

use crate::{app_url, mails, send_mail};

/// The moderation tab an email links to (`/#admin=<section>`, opened by the app).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewSection {
    Review,
    Reports,
    Collections,
    Messages,
    Feedback,
    Budgets,
    /// DSA notices of illegal content.
    Notices,
    /// DSA internal complaints.
    Complaints,
    Users,
}

impl ReviewSection {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Review => "review",
            Self::Reports => "reports",
            Self::Collections => "collections",
            Self::Messages => "messages",
            Self::Feedback => "feedback",
            Self::Budgets => "budgets",
            Self::Notices => "notices",
            Self::Complaints => "complaints",
            Self::Users => "users",
        }
    }
}

type Text = Box<dyn Fn(Locale) -> String + Send + Sync>;
type Lines = Box<dyn Fn(Locale) -> Vec<Option<String>> + Send + Sync>;

/// Something new for a moderator to look at. The text is built per recipient, in their language (`subject(t)`,
/// `lines(t)` in the TS: here the closures receive the locale and translate with it).
pub struct ReviewAlert {
    /// Template name in the email log: FEEDBACK_RECEIVED, PHOTO_REPORTED, SERIES_REPORTED, MESSAGE_REPORTED, SERIES_SUBMITTED,
    /// PHOTOS_SUBMITTED, BUDGET_REQUESTED, STORAGE_QUOTA_NEAR, STORAGE_QUOTA_REACHED, NOTICE_RECEIVED or COMPLAINT_RECEIVED.
    pub kind: &'static str,
    pub section: ReviewSection,
    pub subject: Text,
    pub lines: Lines,
}

/// One moderator to email.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct ReviewRecipient {
    pub email: String,
    pub locale: String,
}

/// `reviewRecipients`: the super admin (SUPER_ADMIN_EMAIL), or every admin when it isn't set. The super admin's
/// address is used (in French) even without an account.
pub async fn review_recipients(p: &Platform) -> platform::Result<Vec<ReviewRecipient>> {
    let only = p.settings.super_admin_email();
    let admins: Vec<ReviewRecipient> = match &only {
        Some(email) => sqlx::query_as(r#"SELECT "email", "locale" FROM "User" WHERE "email" = $1 ORDER BY "id""#).bind(email).fetch_all(&p.pool).await?,
        None => sqlx::query_as(r#"SELECT "email", "locale" FROM "User" WHERE "role" = 'ADMIN' AND "deletedAt" IS NULL ORDER BY "id""#).fetch_all(&p.pool).await?,
    };
    Ok(match (admins.is_empty(), only) {
        (false, _) => admins,
        (true, Some(email)) => vec![ReviewRecipient { email, locale: "fr".into() }],
        (true, None) => Vec::new(),
    })
}

/// `notifyReview`: emails the moderators. Never fails: a problem is only logged.
pub async fn notify_review(p: &Platform, alert: &ReviewAlert) {
    let result: platform::Result<()> = async {
        for a in review_recipients(p).await? {
            let link = format!("{}/#admin={}", app_url(p), alert.section.as_str());
            send_mail(p, mails::to_review(&a.email, alert, &link, platform::i18n::as_locale(Some(&a.locale)))).await?;
        }
        Ok(())
    }
    .await;
    if let Err(e) = result {
        eprintln!("{} notification failed {e:?}", alert.kind);
    }
}

/// `void notifyReview(alert)`: callers don't wait for it, so the member's answer never depends on the mail server.
pub fn spawn_notify_review(p: &Arc<Platform>, alert: ReviewAlert) {
    let p = p.clone();
    tokio::spawn(async move { notify_review(&p, &alert).await });
}
