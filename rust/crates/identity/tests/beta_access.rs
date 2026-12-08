//! # Feature: the closed beta — access requests, decisions and invitations
//!
//! While the beta is closed (`INVITE_ONLY=1` or the `beta` flag, on by default) only approved addresses can sign up,
//! with a password or Google; the super admin (SUPER_ADMIN_EMAIL) never needs a request. Anyone may ask for access:
//! the answer is always the same (existing account, repeat request, decided request), a pending request is refreshed,
//! and the super admin is emailed once per new address. Approving emails a one-time 14-day invitation that creates
//! the account already verified, under the invited address whatever was typed; refusing sends a polite email; both
//! are journaled and can be reversed. An approved address can also sign up the usual way, which uses its request up.
//!
//! ## What is tested
//! `access_requests::{invite_only, request_access, notify_super_admin, assert_may_register, list_access_requests,
//! pending_access_count, decide_access_request, invitation, claim_invitation, mark_access_used, send_beta_welcome}`
//! and the invitation path of `accounts::register`.
//!
//! ## How
//! Port of `access-requests.test.ts` and of the access-request tests of `beta.test.ts`, plus every branch. Emails sent
//! without being awaited (welcome, notification) are waited for with `Ctx::wait_for_mail`.

mod common;

use common::{code, settings, setup_with, signup, PASSWORD};
use identity::access_requests::{
    assert_may_register, decide_access_request, invitation, invite_only, list_access_requests, pending_access_count, request_access, AccessInput, Decision,
};
use identity::accounts::{login, login_with_google, register, GoogleProfile, SignUp};
use mail::beta_welcome_email::BETA_WELCOME_SUBJECT;
use platform::{Error, ErrorCode};

fn ask(email: &str) -> AccessInput<'_> {
    AccessInput { email, first_name: "Jeanne", last_name: "Martin", username: "jeanne_m", creator: false, message: Some("hi"), locale: None, referral_code: None }
}

async fn request_id(ctx: &common::Ctx, email: &str) -> String {
    sqlx::query_scalar(r#"SELECT "id" FROM "AccessRequest" WHERE "email" = $1"#).bind(email).fetch_one(ctx.pool()).await.unwrap()
}

async fn status(ctx: &common::Ctx, email: &str) -> String {
    sqlx::query_scalar(r#"SELECT "status"::text FROM "AccessRequest" WHERE "email" = $1"#).bind(email).fetch_one(ctx.pool()).await.unwrap()
}

async fn invite_only_ctx() -> common::Ctx {
    let ctx = setup_with(settings().with("INVITE_ONLY", "1")).await;
    ctx.set_flag("beta", false).await;
    ctx
}

/// `INVITE_ONLY=1` or the `beta` flag (on by default) close sign-up; with neither, it is open.
#[tokio::test]
async fn the_beta_is_closed_by_invite_only_or_by_the_flag() {
    let ctx = setup_with(settings()).await;
    assert!(invite_only(&ctx.p).await.unwrap());
    ctx.set_flag("beta", false).await;
    assert!(!invite_only(&ctx.p).await.unwrap());
    assert!(invite_only(&invite_only_ctx().await.p).await.unwrap());
}

/// Sign-up (password or Google) is refused until the request is approved; the approval emails an invitation link.
#[tokio::test]
async fn refuses_sign_up_until_the_request_is_approved() {
    let ctx = invite_only_ctx().await;
    let refused = register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap_err();
    platform::background::settle().await;
    assert_eq!(refused.code(), Some(ErrorCode::ACCESS_NOT_GRANTED));
    assert_eq!(refused.message(), "OnlyCase is in closed beta and this address hasn't been granted access yet. Request access first.");
    request_access(&ctx.p, ask("Fan@Test.local")).await.unwrap();
    assert_eq!(code(register(&ctx.p, signup("fan@test.local", "fan")).await), ErrorCode::ACCESS_NOT_GRANTED);
    platform::background::settle().await;
    let google = GoogleProfile { sub: "g1".into(), email: "fan@test.local".into(), email_verified: true, name: None };
    assert_eq!(code(login_with_google(&ctx.p, &google, true, None).await), ErrorCode::ACCESS_NOT_GRANTED);

    let id = request_id(&ctx, "fan@test.local").await;
    assert_eq!(decide_access_request(&ctx.p, &id, true, None).await.unwrap(), Decision { mailed: true });
    let link = ctx.link("fan@test.local", "?invite=");
    assert!(regex::Regex::new(r"^http://app\.test/\?invite=[\w-]+$").unwrap().is_match(&link), "{link}");
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    assert_eq!(ctx.count("User", r#""email" = 'fan@test.local'"#).await, 1);
    // The usual sign-up used the request up.
    let used: (Option<chrono::NaiveDateTime>, Option<String>) = sqlx::query_as(r#"SELECT "usedAt", "userId" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    assert!(used.0.is_some() && used.1.is_some());
}

/// Asking again doesn't reopen a declined request; a later approval lets the address in.
#[tokio::test]
async fn lets_a_declined_address_back_in_only_once_approved() {
    let ctx = invite_only_ctx().await;
    request_access(&ctx.p, ask("fan@test.local")).await.unwrap();
    let id = request_id(&ctx, "fan@test.local").await;
    decide_access_request(&ctx.p, &id, false, None).await.unwrap();
    request_access(&ctx.p, ask("fan@test.local")).await.unwrap();
    assert_eq!(status(&ctx, "fan@test.local").await, "REJECTED");
    assert_eq!(code(register(&ctx.p, signup("fan@test.local", "fan")).await), ErrorCode::ACCESS_NOT_GRANTED);
    platform::background::settle().await;
    decide_access_request(&ctx.p, &id, true, None).await.unwrap();
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
}

/// The approval stands even when its email can't be sent, and says so (`mailed: false`).
#[tokio::test]
async fn approves_even_when_the_email_can_not_be_sent_and_says_so() {
    let db = test_support::TestDb::new().await;
    let mut p = platform::Platform::for_tests(db.pool.clone(), settings().with("INVITE_ONLY", "1"));
    p.mailer = platform::MailTransport::Failing("no smtp".into());
    let p = std::sync::Arc::new(p);
    request_access(&p, ask("fan@test.local")).await.unwrap();
    let id: String = sqlx::query_scalar(r#"SELECT "id" FROM "AccessRequest""#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(decide_access_request(&p, &id, true, None).await.unwrap(), Decision { mailed: false });
    let s: String = sqlx::query_scalar(r#"SELECT "status"::text FROM "AccessRequest""#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(s, "APPROVED");
}

/// Requests from existing accounts are ignored; the listing says who signed up.
#[tokio::test]
async fn ignores_requests_from_existing_accounts_and_lists_who_signed_up() {
    let ctx = setup_with(settings()).await;
    ctx.set_flag("beta", false).await;
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    request_access(&ctx.p, ask("fan@test.local")).await.unwrap();
    assert_eq!(ctx.count("AccessRequest", "").await, 0);

    request_access(&ctx.p, ask("other@test.local")).await.unwrap();
    let id = request_id(&ctx, "other@test.local").await;
    decide_access_request(&ctx.p, &id, true, None).await.unwrap();
    register(&ctx.p, signup("other@test.local", "other")).await.unwrap();
    platform::background::settle().await;
    let approved = list_access_requests(&ctx.p, "APPROVED").await.unwrap();
    assert_eq!(approved.len(), 1);
    assert_eq!((approved[0].email.as_str(), approved[0].registered), ("other@test.local", true));
    assert!(list_access_requests(&ctx.p, "PENDING").await.unwrap().is_empty());
}

/// Open to everyone outside the closed beta.
#[tokio::test]
async fn is_open_to_everyone_outside_the_closed_beta() {
    let ctx = setup_with(settings()).await;
    ctx.set_flag("beta", false).await;
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    assert_eq!(ctx.count("User", "").await, 1);
}

/// The super admin is notified of new requests, once per address, in their language (French by default).
#[tokio::test]
async fn the_super_admin_is_notified_of_new_requests_once_per_address() {
    let ctx = setup_with(settings().with("INVITE_ONLY", "1").with("SUPER_ADMIN_EMAIL", "Boss@Test.local")).await;
    request_access(&ctx.p, ask("Fan@Test.local")).await.unwrap();
    request_access(&ctx.p, ask("fan@test.local")).await.unwrap();
    ctx.wait_for_mail(|m| !m.is_empty()).await;
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    let notes = ctx.sent_to("boss@test.local");
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].subject, platform::i18n::translate(platform::Locale::FR, "New OnlyCase beta access request: {name}", &platform::vars! { "name" => "Jeanne Martin" }));
    // The one-click links point at the decision page with a signed token.
    assert!(notes[0].text.contains("http://app.test/api/access-requests/decide?t="));
}

/// The super admin signs up without a request, is the only moderator, and other admins are demoted.
#[tokio::test]
async fn the_super_admin_signs_up_without_a_request_and_is_the_only_moderator() {
    let ctx = setup_with(settings().with("INVITE_ONLY", "1").with("SUPER_ADMIN_EMAIL", "Boss@Test.local")).await;
    assert!(assert_may_register(&ctx.p, "BOSS@test.local").await.is_ok());
    platform::background::settle().await;
    register(&ctx.p, signup("Boss@Test.local", "boss")).await.unwrap();
    platform::background::settle().await;
    ctx.exec(r#"UPDATE "User" SET "emailVerifiedAt" = now() WHERE "email" = 'boss@test.local'"#).await;
    let fan = ctx.member("fan", None).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, fan.id)).await;
    let fan_session = ctx.session_for(&fan.id).await;
    let headers = |t: &str| {
        let mut h = axum::http::HeaderMap::new();
        h.insert("cookie", format!("oc_session={t}").parse().unwrap());
        h
    };
    assert_eq!(code(platform::auth::require_admin(&ctx.p, &headers(&fan_session)).await), ErrorCode::NOT_FOUND);
    assert_eq!(platform::auth::demote_other_admins(&ctx.p).await.unwrap(), 1);
    assert_eq!(ctx.user_by_id(&fan.id).await.role, "USER");
    let boss = ctx.user("boss@test.local").await;
    let boss_session = ctx.session_for(&boss.id).await;
    assert_eq!(platform::auth::current_user(&ctx.p, &headers(&boss_session)).await.unwrap().unwrap().role, "ADMIN");
    assert_eq!(platform::auth::require_admin(&ctx.p, &headers(&boss_session)).await.unwrap().email, "boss@test.local");
}

/// A queued request is listed (and counted); the invitation creates a verified account under the invited address,
/// signs it in at once, is used up, journaled with the moderator, and the welcome email follows.
#[tokio::test]
async fn an_approval_emails_a_one_time_link_that_creates_a_verified_account() {
    let ctx = setup_with(settings()).await;
    let admin = ctx.member("admin", None).await;
    request_access(&ctx.p, ask("Jeanne@Test.local")).await.unwrap();
    let pending = list_access_requests(&ctx.p, "PENDING").await.unwrap();
    assert_eq!((pending[0].first_name.as_str(), pending[0].last_name.as_str(), pending[0].username.as_deref(), pending[0].email.as_str()), ("Jeanne", "Martin", Some("jeanne_m"), "jeanne@test.local"));
    assert_eq!(pending_access_count(&ctx.p).await.unwrap(), 1);
    assert_eq!(code(register(&ctx.p, signup("jeanne@test.local", "jeanne")).await), ErrorCode::ACCESS_NOT_GRANTED);
    platform::background::settle().await;

    decide_access_request(&ctx.p, &request_id(&ctx, "jeanne@test.local").await, true, Some(&admin.id)).await.unwrap();
    let token = ctx.invite_token("jeanne@test.local");
    let invite = invitation(&ctx.p, &token).await.unwrap().unwrap();
    assert_eq!((invite.email.as_str(), invite.first_name.as_str(), invite.username.as_deref()), ("jeanne@test.local", "Jeanne", Some("jeanne_m")));

    let user_id = register(&ctx.p, SignUp { invite_token: Some(&token), ..signup("someone-else@test.local", "jeanne") }).await.unwrap().unwrap();
    platform::background::settle().await;
    let user = ctx.user_by_id(&user_id).await;
    assert_eq!(user.email, "jeanne@test.local");
    assert!(user.email_verified_at.is_some());
    assert_eq!(login(&ctx.p, "jeanne@test.local", PASSWORD).await.unwrap().id, user_id);
    ctx.wait_for_mail(|m| m.iter().filter(|m| m.to == "jeanne@test.local" && m.subject == BETA_WELCOME_SUBJECT).count() == 1).await;

    assert_eq!(invitation(&ctx.p, &token).await.unwrap(), None);
    assert_eq!(code(register(&ctx.p, SignUp { invite_token: Some(&token), ..signup("", "jeanne2") }).await), ErrorCode::INVALID_TOKEN);
    platform::background::settle().await;
    let approved = list_access_requests(&ctx.p, "APPROVED").await.unwrap();
    assert_eq!((approved[0].registered, approved[0].decided_by.as_deref()), (true, Some("admin")));
    let label: String = sqlx::query_scalar(r#"SELECT "targetLabel" FROM "ModerationLog" WHERE "action" = 'APPROVE_ACCESS'"#).fetch_one(ctx.pool()).await.unwrap();
    assert!(label.contains("jeanne@test.local"));
    let request_user: Option<String> = sqlx::query_scalar(r#"SELECT "userId" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(request_user.as_deref(), Some(user_id.as_str()));
}

/// A taken username keeps the invitation usable; an expired one is refused and flagged; approving again issues a new
/// link and the old one stays dead.
#[tokio::test]
async fn keeps_the_invitation_when_the_username_is_taken_and_refuses_an_expired_one() {
    let ctx = setup_with(settings()).await;
    let admin = ctx.member("admin", None).await;
    test_support::create_user(ctx.pool(), test_support::NewUser { email: "x@test.local", username: "jeanne", ..Default::default() }).await;
    request_access(&ctx.p, ask("Jeanne@Test.local")).await.unwrap();
    let id = request_id(&ctx, "jeanne@test.local").await;
    decide_access_request(&ctx.p, &id, true, Some(&admin.id)).await.unwrap();
    let token = ctx.invite_token("jeanne@test.local");
    assert_eq!(code(register(&ctx.p, SignUp { invite_token: Some(&token), ..signup("", "jeanne") }).await), ErrorCode::USERNAME_TAKEN);
    platform::background::settle().await;
    assert!(invitation(&ctx.p, &token).await.unwrap().is_some());

    ctx.exec(r#"UPDATE "AccessRequest" SET "inviteExpiresAt" = now() - interval '1 second'"#).await;
    assert_eq!(code(register(&ctx.p, SignUp { invite_token: Some(&token), ..signup("", "jeanne_m") }).await), ErrorCode::INVALID_TOKEN);
    platform::background::settle().await;
    assert!(list_access_requests(&ctx.p, "APPROVED").await.unwrap()[0].invite_expired);
    decide_access_request(&ctx.p, &id, true, Some(&admin.id)).await.unwrap();
    let fresh = ctx.invite_token("jeanne@test.local");
    assert_ne!(fresh, token);
    assert_eq!(code(register(&ctx.p, SignUp { invite_token: Some(&token), ..signup("", "jeanne_m") }).await), ErrorCode::INVALID_TOKEN);
    platform::background::settle().await;
    assert!(register(&ctx.p, SignUp { invite_token: Some(&fresh), ..signup("", "jeanne_m") }).await.unwrap().is_some());
    platform::background::settle().await;
}

/// Members and repeat requests get the same answer, a pending request is refreshed, a refusal emails the person and is
/// journaled with the moderator.
#[tokio::test]
async fn answers_the_same_way_for_members_and_repeat_requests_and_emails_a_polite_refusal() {
    let ctx = setup_with(settings()).await;
    let admin = ctx.member("admin", None).await;
    ctx.member("member", None).await;
    request_access(&ctx.p, ask("member@test.local")).await.unwrap();
    request_access(&ctx.p, ask("Jeanne@Test.local")).await.unwrap();
    request_access(&ctx.p, AccessInput { first_name: " Other ", message: Some("   "), ..ask("jeanne@test.local") }).await.unwrap();
    let pending = list_access_requests(&ctx.p, "PENDING").await.unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!((pending[0].email.as_str(), pending[0].first_name.as_str(), pending[0].message.as_deref()), ("jeanne@test.local", "Other", None));

    decide_access_request(&ctx.p, &request_id(&ctx, "jeanne@test.local").await, false, Some(&admin.id)).await.unwrap();
    let last = ctx.sent().last().cloned().unwrap();
    assert_eq!((last.to.as_str(), last.subject.as_str()), ("jeanne@test.local", "Your OnlyCase beta request"));
    assert!(list_access_requests(&ctx.p, "PENDING").await.unwrap().is_empty());
    let by: Option<String> = sqlx::query_scalar(r#"SELECT "adminId" FROM "ModerationLog" WHERE "action" = 'REJECT_ACCESS'"#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(by.as_deref(), Some(admin.id.as_str()));
}

/// Refusing an already refused request does nothing; deciding on a used request or an unknown one is refused.
#[tokio::test]
async fn decisions_on_refused_used_or_unknown_requests() {
    let ctx = setup_with(settings()).await;
    request_access(&ctx.p, ask("jeanne@test.local")).await.unwrap();
    let id = request_id(&ctx, "jeanne@test.local").await;
    decide_access_request(&ctx.p, &id, false, None).await.unwrap();
    ctx.p.mailer.clear();
    assert_eq!(decide_access_request(&ctx.p, &id, false, None).await.unwrap(), Decision { mailed: false });
    assert!(ctx.sent().is_empty());
    assert_eq!(ctx.count("ModerationLog", "").await, 1);
    ctx.exec(r#"UPDATE "AccessRequest" SET "usedAt" = now()"#).await;
    match decide_access_request(&ctx.p, &id, true, None).await {
        Err(e @ Error::App { .. }) => assert_eq!((e.code(), e.message()), (Some(ErrorCode::INVALID_INPUT), "This person has already created their account.".to_string())),
        other => panic!("{other:?}"),
    }
    assert_eq!(code(decide_access_request(&ctx.p, "nope", true, None).await), ErrorCode::NOT_FOUND);
}

/// The welcome email goes to closed-beta accounts only.
#[tokio::test]
async fn the_welcome_email_is_for_the_closed_beta_only() {
    let ctx = setup_with(settings()).await;
    ctx.set_flag("beta", false).await;
    assert_eq!(register(&ctx.p, signup("free@test.local", "free")).await.unwrap(), None);
    platform::background::settle().await;
    assert_eq!(ctx.sent().last().unwrap().subject, "Confirm your OnlyCase email address");
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert!(ctx.with_subject(BETA_WELCOME_SUBJECT).is_empty());
}

/// An approved address that signs up the usual way during the beta gets the welcome email too.
#[tokio::test]
async fn an_approved_address_signing_up_normally_is_welcomed() {
    let ctx = invite_only_ctx().await;
    request_access(&ctx.p, ask("fan@test.local")).await.unwrap();
    decide_access_request(&ctx.p, &request_id(&ctx, "fan@test.local").await, true, None).await.unwrap();
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    ctx.wait_for_mail(|m| m.iter().any(|m| m.to == "fan@test.local" && m.subject == BETA_WELCOME_SUBJECT)).await;
}

/// Without SUPER_ADMIN_EMAIL nobody is notified of a new request.
#[tokio::test]
async fn nobody_is_notified_without_a_super_admin() {
    let ctx = invite_only_ctx().await;
    request_access(&ctx.p, ask("fan@test.local")).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    assert!(ctx.sent().is_empty());
}
