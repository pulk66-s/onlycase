//! Closed beta (`src/server/access-requests.ts`): access requests, the moderators' decisions, one-time invitations.
//!
//! During the closed beta (`INVITE_ONLY=1`, or the `beta` flag, on by default) sign-up — password or Google — is limited
//! to addresses whose request was approved. An approved person gets a one-time link that creates the account already
//! verified; they can also sign up the usual way with the approved address.

use chrono::NaiveDateTime;
use mail::access_email::{full_name, sign_access_action, AccessAction, AccessLinks, RequestInfo};
use mail::{app_url, mails, send_mail};
use platform::session::{new_token, sha256};
use platform::text::js_trim;
use platform::time::iso;
use platform::{AppState, Error, ErrorCode, Flag, Locale, Platform, Result};
use serde::Serialize;
use sqlx::PgConnection;

/// Validity of an invitation link, in days.
pub const INVITE_DAYS: i64 = 14;
pub const MAX_ACCESS_MESSAGE: usize = 500;

fn normalize(e: &str) -> String {
    js_trim(e).to_lowercase()
}

/// `inviteOnly()`.
pub async fn invite_only(p: &Platform) -> Result<bool> {
    Ok(p.settings.is("INVITE_ONLY", "1") || p.flags.is_enabled(Flag::Beta).await?)
}

/// `sendBetaWelcome`: welcome email of an account created during the closed beta. Never fails (errors are logged).
pub async fn send_beta_welcome(p: &Platform, email: &str) {
    let outcome = async {
        if invite_only(p).await? {
            send_mail(p, mails::beta_welcome(p, email)).await?;
        }
        Ok::<_, Error>(())
    }
    .await;
    if let Err(e) = outcome {
        eprintln!("beta welcome email failed {e:?}");
    }
}

/// `void sendBetaWelcome(email)`: started without being awaited.
pub fn spawn_beta_welcome(p: &AppState, email: &str) {
    let (p, email) = (p.clone(), email.to_string());
    tokio::spawn(async move { send_beta_welcome(&p, &email).await });
}

pub struct AccessInput<'a> {
    pub email: &'a str,
    pub first_name: &'a str,
    pub last_name: &'a str,
    /// Username the person would like: pre-fills the invitation sign-up form (not reserved).
    pub username: &'a str,
    pub creator: bool,
    pub message: Option<&'a str>,
    pub locale: Option<Locale>,
    /// Code of the referral link the person came through: kept with the request.
    pub referral_code: Option<&'a str>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct CreatedRequest {
    id: String,
    email: String,
    first_name: String,
    last_name: String,
    username: Option<String>,
    creator: bool,
    message: Option<String>,
    created_at: NaiveDateTime,
}

/// `requestAccess`: always succeeds silently (existing account, pending, approved or refused request: same answer).
pub async fn request_access(p: &AppState, input: AccessInput<'_>) -> Result<()> {
    let email = normalize(input.email);
    let exists: Option<String> = sqlx::query_scalar(r#"SELECT "id" FROM "User" WHERE "email" = $1"#).bind(&email).fetch_optional(&p.pool).await?;
    if exists.is_some() {
        return Ok(());
    }
    let referrer = engagement::referrals::referrer_by_code(p, input.referral_code).await?;
    let referrer_id = referrer.as_ref().map(|r| r.id.clone());
    let first_name = js_trim(input.first_name).to_string();
    let last_name = js_trim(input.last_name).to_string();
    let username = js_trim(input.username).to_string();
    let message = input.message.map(|m| js_trim(m).to_string()).filter(|m| !m.is_empty());
    let locale = input.locale.unwrap_or_default().as_str();
    let existing: Option<String> = sqlx::query_scalar(r#"SELECT "status"::text FROM "AccessRequest" WHERE "email" = $1"#).bind(&email).fetch_optional(&p.pool).await?;
    // A pending request is refreshed; a decided one stays as it is.
    if let Some(status) = existing {
        if status == "PENDING" {
            sqlx::query(
                r#"UPDATE "AccessRequest" SET "firstName" = $2, "lastName" = $3, "username" = $4, "creator" = $5, "message" = $6, "locale" = $7, "referrerId" = COALESCE($8, "referrerId")
                   WHERE "email" = $1"#,
            )
            .bind(&email)
            .bind(&first_name)
            .bind(&last_name)
            .bind(&username)
            .bind(input.creator)
            .bind(&message)
            .bind(locale)
            .bind(&referrer_id)
            .execute(&p.pool)
            .await?;
        }
        return Ok(());
    }
    let created: std::result::Result<CreatedRequest, sqlx::Error> = sqlx::query_as(
        r#"INSERT INTO "AccessRequest" ("id", "email", "firstName", "lastName", "username", "creator", "message", "locale", "referrerId", "createdAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING "id", "email", "firstName", "lastName", "username", "creator", "message", "createdAt""#,
    )
    .bind(platform::db::new_id())
    .bind(&email)
    .bind(&first_name)
    .bind(&last_name)
    .bind(&username)
    .bind(input.creator)
    .bind(&message)
    .bind(locale)
    .bind(&referrer_id)
    .bind(p.now())
    .fetch_one(&p.pool)
    .await;
    let created = match created {
        Ok(c) => c,
        Err(e) => {
            let e = Error::from(e);
            if e.is_unique_violation() {
                return Ok(()); // same address sent twice at once
            }
            return Err(e);
        }
    };
    // Not awaited: the answer must not take longer (or fail) depending on the mail server.
    let p = p.clone();
    tokio::spawn(async move {
        let info = RequestInfo { email: created.email, first_name: created.first_name, last_name: created.last_name, username: created.username, creator: created.creator, message: created.message, created_at: Some(created.created_at), referrer: referrer.map(|r| r.username) };
        notify_super_admin(&p, &created.id, &info).await;
    });
    Ok(())
}

/// `notifySuperAdmin`: emails the super admin about a new request (when SUPER_ADMIN_EMAIL is set). Never fails.
pub async fn notify_super_admin(p: &Platform, request_id: &str, req: &RequestInfo) {
    let Some(to) = p.settings.super_admin_email() else { return };
    let outcome = async {
        let admin_locale: Option<String> = sqlx::query_scalar(r#"SELECT "locale" FROM "User" WHERE "email" = $1"#).bind(&to).fetch_optional(&p.pool).await?;
        let link = |action| {
            sign_access_action(&p.settings, request_id, action, p.clock.now_millis()).map(|token| format!("{}/api/access-requests/decide?t={token}", app_url(p)))
        };
        let links = AccessLinks { panel: app_url(p), approve: link(AccessAction::Approve), reject: link(AccessAction::Reject) };
        let locale = platform::i18n::as_locale(Some(admin_locale.as_deref().unwrap_or("fr")));
        send_mail(p, mails::access_requested(&to, req, &links, locale)).await
    }
    .await;
    if let Err(e) = outcome {
        eprintln!("access request notification failed {e:?}");
    }
}

/// `assertMayRegister`: throws unless the address may create an account (always allowed outside the closed beta).
pub async fn assert_may_register(p: &Platform, email_raw: &str) -> Result<()> {
    if platform::auth::is_super_admin(p, email_raw) || !invite_only(p).await? {
        return Ok(());
    }
    let status: Option<String> =
        sqlx::query_scalar(r#"SELECT "status"::text FROM "AccessRequest" WHERE "email" = $1"#).bind(normalize(email_raw)).fetch_optional(&p.pool).await?;
    if status.as_deref() != Some("APPROVED") {
        return Err(Error::msg(
            ErrorCode::ACCESS_NOT_GRANTED,
            "OnlyCase is in closed beta and this address hasn't been granted access yet. Request access first.",
        ));
    }
    Ok(())
}

/// One line of the admin listing.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessRequestView {
    pub id: String,
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    pub username: Option<String>,
    pub creator: bool,
    pub message: Option<String>,
    pub status: String,
    #[serde(with = "iso")]
    pub created_at: NaiveDateTime,
    #[serde(with = "iso::option")]
    pub reviewed_at: Option<NaiveDateTime>,
    pub registered: bool,
    pub decided_by: Option<String>,
    pub referred_by: Option<String>,
    /// Approved, not signed up yet, and the invitation link no longer valid: the moderator can send a fresh one.
    pub invite_expired: bool,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct RequestRow {
    id: String,
    email: String,
    first_name: String,
    last_name: String,
    username: Option<String>,
    creator: bool,
    message: Option<String>,
    status: String,
    created_at: NaiveDateTime,
    reviewed_at: Option<NaiveDateTime>,
    used_at: Option<NaiveDateTime>,
    invite_expires_at: Option<NaiveDateTime>,
    decided_by: Option<String>,
    referred_by: Option<String>,
}

/// `listAccessRequests(status)`: oldest first while pending, newest first otherwise, 200 at most.
pub async fn list_access_requests(p: &Platform, status: &str) -> Result<Vec<AccessRequestView>> {
    let order = if status == "PENDING" { "ASC" } else { "DESC" };
    let rows: Vec<RequestRow> = sqlx::query_as(&format!(
        r#"SELECT r."id", r."email", r."firstName", r."lastName", r."username", r."creator", r."message", r."status"::text AS "status", r."createdAt", r."reviewedAt",
                  r."usedAt", r."inviteExpiresAt", d."username" AS "decidedBy", f."username" AS "referredBy"
           FROM "AccessRequest" r LEFT JOIN "User" d ON d."id" = r."decidedById" LEFT JOIN "User" f ON f."id" = r."referrerId"
           WHERE r."status" = $1::"AccessRequestStatus" ORDER BY r."createdAt" {order} LIMIT 200"#
    ))
    .bind(status)
    .fetch_all(&p.pool)
    .await?;
    let now = p.now();
    let emails: Vec<String> = rows.iter().map(|r| r.email.clone()).collect();
    let registered: std::collections::HashSet<String> =
        sqlx::query_scalar::<_, String>(r#"SELECT "email" FROM "User" WHERE "email" = ANY($1)"#).bind(&emails).fetch_all(&p.pool).await?.into_iter().collect();
    Ok(rows
        .into_iter()
        .map(|r| {
            let is_registered = registered.contains(&r.email);
            let invite_expired = r.status == "APPROVED" && r.used_at.is_none() && !is_registered && r.invite_expires_at.is_none_or(|at| at <= now);
            AccessRequestView {
                id: r.id,
                email: r.email,
                first_name: r.first_name,
                last_name: r.last_name,
                username: r.username,
                creator: r.creator,
                message: r.message,
                status: r.status,
                created_at: r.created_at,
                reviewed_at: r.reviewed_at,
                registered: is_registered,
                decided_by: r.decided_by,
                referred_by: r.referred_by,
                invite_expired,
            }
        })
        .collect())
}

/// `pendingAccessCount`.
pub async fn pending_access_count(p: &Platform) -> Result<i64> {
    Ok(sqlx::query_scalar(r#"SELECT count(*) FROM "AccessRequest" WHERE "status" = 'PENDING'"#).fetch_one(&p.pool).await?)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Decision {
    /// false: the email couldn't be sent, the moderator should tell the person another way.
    pub mailed: bool,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct DecidedRow {
    id: String,
    email: String,
    first_name: String,
    last_name: String,
    locale: String,
    status: String,
    used_at: Option<NaiveDateTime>,
}

/// `decideAccessRequest`: approves (with a fresh one-time invitation) or refuses (with a polite email) a request. A
/// decision can be reversed. `admin_id` is `None` when decided from the super admin's email links.
pub async fn decide_access_request(p: &Platform, id: &str, approve: bool, admin_id: Option<&str>) -> Result<Decision> {
    let req: Option<DecidedRow> =
        sqlx::query_as(r#"SELECT "id", "email", "firstName", "lastName", "locale", "status"::text AS "status", "usedAt" FROM "AccessRequest" WHERE "id" = $1"#)
            .bind(id)
            .fetch_optional(&p.pool)
            .await?;
    let req = req.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let status = if approve { "APPROVED" } else { "REJECTED" };
    if !approve && req.status == status {
        return Ok(Decision { mailed: false });
    }
    if req.used_at.is_some() {
        return Err(Error::msg(ErrorCode::INVALID_INPUT, "This person has already created their account."));
    }
    let token = approve.then(new_token);
    let now = p.now();
    let mut tx = p.pool.begin().await?;
    sqlx::query(
        r#"UPDATE "AccessRequest" SET "status" = $2::"AccessRequestStatus", "reviewedAt" = $3, "decidedById" = $4, "inviteTokenHash" = $5, "inviteExpiresAt" = $6
           WHERE "id" = $1"#,
    )
    .bind(&req.id)
    .bind(status)
    .bind(now)
    .bind(admin_id)
    .bind(token.as_deref().map(sha256))
    .bind(token.as_ref().map(|_| now + chrono::Duration::milliseconds(INVITE_DAYS * 86_400_000)))
    .execute(&mut *tx)
    .await?;
    let action = if approve { "APPROVE_ACCESS" } else { "REJECT_ACCESS" };
    platform::audit::log(&mut tx, admin_id, action, "access", &req.id, &format!("{} <{}>", full_name(&req.first_name, &req.last_name), req.email), None, now).await?;
    tx.commit().await?;
    let locale = platform::i18n::as_locale(Some(&req.locale));
    let mail = match &token {
        Some(token) => mails::access_approved(&req.email, &req.first_name, &format!("{}/?invite={token}", app_url(p)), locale),
        None => mails::access_rejected(&req.email, &req.first_name, locale),
    };
    match send_mail(p, mail).await {
        Ok(()) => Ok(Decision { mailed: true }),
        Err(e) => {
            eprintln!("access decision email failed {e:?}");
            Ok(Decision { mailed: false })
        }
    }
}

/// Who an invitation is for (`invitation(token)`), shown by the sign-up form.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct Invitation {
    pub email: String,
    pub first_name: String,
    pub username: Option<String>,
}

const VALID_INVITE: &str = r#""inviteTokenHash" = $1 AND "status" = 'APPROVED' AND "usedAt" IS NULL AND "inviteExpiresAt" > $2"#;

fn invalid_invitation() -> Error {
    Error::msg(ErrorCode::INVALID_TOKEN, "This invitation is invalid, already used or expired.")
}

/// `invitation(token)`: `None` when the link is invalid, used or expired.
pub async fn invitation(p: &Platform, token: &str) -> Result<Option<Invitation>> {
    Ok(sqlx::query_as(&format!(r#"SELECT "email", "firstName", "username" FROM "AccessRequest" WHERE {VALID_INVITE} LIMIT 1"#))
        .bind(sha256(token))
        .bind(p.now())
        .fetch_optional(&p.pool)
        .await?)
}

/// `claimInvitation`: uses up an invitation for the account being created, in the caller's transaction. Returns the
/// request's id and the invited address.
pub async fn claim_invitation(p: &Platform, conn: &mut PgConnection, token: &str) -> Result<(String, String)> {
    let now = p.now();
    let r: Option<(String, String)> = sqlx::query_as(&format!(r#"SELECT "id", "email" FROM "AccessRequest" WHERE {VALID_INVITE} LIMIT 1"#))
        .bind(sha256(token))
        .bind(now)
        .fetch_optional(&mut *conn)
        .await?;
    let (id, email) = r.ok_or_else(invalid_invitation)?;
    let claimed = sqlx::query(r#"UPDATE "AccessRequest" SET "usedAt" = $2 WHERE "id" = $1 AND "usedAt" IS NULL"#).bind(&id).bind(now).execute(&mut *conn).await?;
    if claimed.rows_affected() != 1 {
        return Err(invalid_invitation());
    }
    Ok((id, email))
}

/// `markAccessUsed`: an approved address signed up without the link — its request is used up by that account.
pub async fn mark_access_used(p: &Platform, email: &str, user_id: &str) -> Result<()> {
    sqlx::query(r#"UPDATE "AccessRequest" SET "usedAt" = $3, "userId" = $2 WHERE "email" = $1 AND "status" = 'APPROVED' AND "usedAt" IS NULL"#)
        .bind(normalize(email))
        .bind(user_id)
        .bind(p.now())
        .execute(&p.pool)
        .await?;
    Ok(())
}
