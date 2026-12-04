//! The `User` row, as the services read it.

use chrono::NaiveDateTime;

/// Every column of `User` (`u` alias), for [`User`].
pub const USER_COLUMNS: &str = r#"u."id", u."email", u."username", u."role"::text AS "role", u."ageVerifiedAt", u."passwordHash",
    u."emailVerifiedAt", u."googleId", u."termsAcceptedAt", u."termsVersion", u."adultDeclaredAt", u."withdrawalWaivedAt",
    u."selfExcludedUntil", u."spendAlertEmails", u."weeklySpendLimitCents", u."pendingWeeklySpendLimitCents", u."pendingLimitAt",
    u."bannedAt", u."banReason", u."deletedAt", u."locale", u."testBudgetCents", u."tradingOptInAt", u."referralCode",
    u."referredById", u."referralCredits", u."createdAt""#;

#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub email: String,
    pub username: String,
    /// USER, CREATOR or ADMIN.
    pub role: String,
    pub age_verified_at: Option<NaiveDateTime>,
    pub password_hash: Option<String>,
    pub email_verified_at: Option<NaiveDateTime>,
    pub google_id: Option<String>,
    pub terms_accepted_at: Option<NaiveDateTime>,
    pub terms_version: Option<String>,
    pub adult_declared_at: Option<NaiveDateTime>,
    pub withdrawal_waived_at: Option<NaiveDateTime>,
    pub self_excluded_until: Option<NaiveDateTime>,
    pub spend_alert_emails: bool,
    pub weekly_spend_limit_cents: Option<i32>,
    pub pending_weekly_spend_limit_cents: Option<i32>,
    pub pending_limit_at: Option<NaiveDateTime>,
    pub banned_at: Option<NaiveDateTime>,
    pub ban_reason: Option<String>,
    pub deleted_at: Option<NaiveDateTime>,
    pub locale: String,
    pub test_budget_cents: i32,
    pub trading_opt_in_at: Option<NaiveDateTime>,
    pub referral_code: Option<String>,
    pub referred_by_id: Option<String>,
    pub referral_credits: i32,
    pub created_at: NaiveDateTime,
    /// Not a column: set by `current_user` (flag twoFactor) when a moderator's session did not pass two-factor
    /// authentication; [`crate::auth::may_moderate`] then sees a member.
    #[sqlx(skip)]
    pub two_factor_locked: bool,
}

impl User {
    pub fn locale(&self) -> crate::Locale {
        crate::i18n::as_locale(Some(&self.locale))
    }
}
