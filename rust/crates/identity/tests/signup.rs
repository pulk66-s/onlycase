//! # Feature: sign-up with a password and email verification
//!
//! Creating an account needs the "18 years old" and terms boxes, a strong password and a free username. The account is
//! created unverified and a 24-hour link is emailed; sign-in is refused until the address is verified. Signing up again
//! with an existing address reveals nothing (same answer) and only resends the link to an unverified password account.
//! Verifying also validates adulthood while `AGE_VERIFICATION=mock` (never in production) and rewards the referrer.
//!
//! ## What is tested
//! `accounts::{register, verify_email, resend_verification, login}` and `users::create_user`.
//!
//! ## How
//! Port of `describe("sign-up and email verification")` of `accounts.test.ts`, plus the branches it skipped. Emails are
//! captured in memory and their links followed (`Ctx::verify_token`); the database is read in SQL.

mod common;

use common::{code, setup, setup_with, settings, signup, PASSWORD};
use identity::accounts::{login, register, resend_verification, verify_email, SignUp};
use platform::ErrorCode;

/// The account is created unverified (address normalised, password hashed), one link is emailed, and sign-in says
/// EMAIL_NOT_VERIFIED with the right password, INVALID_CREDENTIALS with a wrong one.
#[tokio::test]
async fn creates_an_unverified_account_sends_a_link_and_refuses_sign_in_until_verified() {
    let ctx = setup().await;
    assert_eq!(register(&ctx.p, signup("Fan@Test.local", "fan")).await.unwrap(), None);
    platform::background::settle().await;
    let sent = ctx.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].to, "fan@test.local");
    assert!(sent[0].text.contains("http://app.test/api/auth/verify-email?token="));
    let u = ctx.user("fan@test.local").await;
    assert_eq!(u.email_verified_at, None);
    assert!(!u.password_hash.as_deref().unwrap().contains(PASSWORD));
    assert_eq!(u.terms_version.as_deref(), Some(economy::company::terms_version_for("en")));
    assert!(u.terms_accepted_at.is_some() && u.adult_declared_at.is_some());
    assert_eq!(code(login(&ctx.p, "fan@test.local", PASSWORD).await), ErrorCode::EMAIL_NOT_VERIFIED);
    assert_eq!(code(login(&ctx.p, "fan@test.local", "wrong-password").await), ErrorCode::INVALID_CREDENTIALS);
    // Its first server seed of the verifiable draw is there.
    assert_eq!(ctx.count("ServerSeed", &format!(r#""userId" = '{}' AND "revealedAt" IS NULL"#, u.id)).await, 1);
}

/// The link verifies the address and, in mock mode, the adulthood; it works only once.
#[tokio::test]
async fn the_link_verifies_the_address_and_adulthood_in_mock_mode_only_once() {
    let ctx = setup_with(settings().with("AGE_VERIFICATION", "mock")).await;
    ctx.set_flag("beta", false).await;
    register(&ctx.p, signup("Fan@Test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    let t = ctx.verify_token("fan@test.local");
    verify_email(&ctx.p, &t).await.unwrap();
    let u = login(&ctx.p, "FAN@test.local", PASSWORD).await.unwrap();
    assert!(u.email_verified_at.is_some());
    assert!(u.age_verified_at.is_some());
    assert_eq!(code(verify_email(&ctx.p, &t).await), ErrorCode::INVALID_TOKEN);
}

/// Without `AGE_VERIFICATION=mock`, or in production, verifying the email does not validate the age.
#[tokio::test]
async fn age_is_only_validated_by_the_mock_outside_production() {
    for s in [settings(), settings().with("AGE_VERIFICATION", "mock").with("NODE_ENV", "production").with("SEED_MASTER_KEY", &"ab".repeat(32))] {
        let ctx = setup_with(s).await;
        ctx.set_flag("beta", false).await;
        register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
        platform::background::settle().await;
        verify_email(&ctx.p, &ctx.verify_token("fan@test.local")).await.unwrap();
        let u = ctx.user("fan@test.local").await;
        assert!(u.email_verified_at.is_some());
        assert_eq!(u.age_verified_at, None);
    }
}

/// Age and terms are required, the password must be strong and the username free.
#[tokio::test]
async fn requires_age_and_terms_a_strong_password_and_a_free_username() {
    let ctx = setup().await;
    assert_eq!(code(register(&ctx.p, SignUp { adult: false, ..signup("fan@test.local", "fan") }).await), ErrorCode::CONSENT_REQUIRED);
    platform::background::settle().await;
    assert_eq!(code(register(&ctx.p, SignUp { accept_terms: false, ..signup("fan@test.local", "fan") }).await), ErrorCode::CONSENT_REQUIRED);
    platform::background::settle().await;
    assert_eq!(code(register(&ctx.p, SignUp { password: "short", ..signup("fan@test.local", "fan") }).await), ErrorCode::WEAK_PASSWORD);
    platform::background::settle().await;
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    let taken = register(&ctx.p, signup("other@test.local", "fan")).await.unwrap_err();
    platform::background::settle().await;
    assert_eq!(taken.code(), Some(ErrorCode::USERNAME_TAKEN));
    assert_eq!(taken.message(), "This username is already taken.");
    assert_eq!(ctx.count("User", "").await, 1);
}

/// A second sign-up with the same address creates nothing and resends the link; `resend_verification` too; the older
/// link stops working once replaced.
#[tokio::test]
async fn a_second_sign_up_with_the_same_address_reveals_nothing_and_resends_the_link() {
    let ctx = setup().await;
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    let first = ctx.verify_token("fan@test.local");
    register(&ctx.p, signup("fan@test.local", "other")).await.unwrap();
    platform::background::settle().await;
    assert_eq!(ctx.sent().len(), 2);
    assert_eq!(ctx.count("User", "").await, 1);
    resend_verification(&ctx.p, "fan@test.local").await.unwrap();
    platform::background::settle().await;
    assert_eq!(ctx.sent().len(), 3);
    assert_eq!(code(verify_email(&ctx.p, &first).await), ErrorCode::INVALID_TOKEN);
    verify_email(&ctx.p, &ctx.verify_token("fan@test.local")).await.unwrap();
}

/// Nothing is (re)sent to a verified address, to an unknown one, or to an account without a password (Google only).
#[tokio::test]
async fn nothing_is_resent_to_a_verified_unknown_or_password_less_account() {
    let ctx = setup().await;
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    verify_email(&ctx.p, &ctx.verify_token("fan@test.local")).await.unwrap();
    ctx.p.mailer.clear();
    register(&ctx.p, signup("fan@test.local", "fan2")).await.unwrap();
    platform::background::settle().await;
    resend_verification(&ctx.p, "fan@test.local").await.unwrap();
    platform::background::settle().await;
    resend_verification(&ctx.p, "nobody@test.local").await.unwrap();
    platform::background::settle().await;
    ctx.member("google_only", None).await;
    ctx.exec(r#"UPDATE "User" SET "emailVerifiedAt" = NULL WHERE "username" = 'google_only'"#).await;
    resend_verification(&ctx.p, "google_only@test.local").await.unwrap();
    platform::background::settle().await;
    assert!(ctx.sent().is_empty());
}

/// A link is refused once expired (24 h) and when it is a password reset link.
#[tokio::test]
async fn an_expired_or_wrong_purpose_link_is_invalid() {
    let ctx = setup().await;
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    let t = ctx.verify_token("fan@test.local");
    ctx.p.clock.advance(chrono::Duration::hours(24));
    assert_eq!(code(verify_email(&ctx.p, &t).await), ErrorCode::INVALID_TOKEN);
    ctx.p.clock.release();
    ctx.exec(r#"UPDATE "EmailToken" SET "purpose" = 'RESET_PASSWORD'"#).await;
    assert_eq!(code(verify_email(&ctx.p, &t).await), ErrorCode::INVALID_TOKEN);
    assert_eq!(code(verify_email(&ctx.p, "made-up-token").await), ErrorCode::INVALID_TOKEN);
}

/// The account keeps the language of the sign-up (the verification email is written in it).
#[tokio::test]
async fn the_account_and_its_email_use_the_sign_up_language() {
    let ctx = setup().await;
    register(&ctx.p, SignUp { locale: Some(platform::Locale::FR), ..signup("fan@test.local", "fan") }).await.unwrap();
    platform::background::settle().await;
    assert_eq!(ctx.user("fan@test.local").await.locale, "fr");
    assert_eq!(ctx.sent()[0].subject, platform::i18n::t(platform::Locale::FR, "Confirm your OnlyCase email address"));
}

/// A failing mail server no longer fails the sign-up: the verification email leaves after the answer (so its time and its
/// failures never depend on the address); the failure is in the email log and the member can ask for the link again.
#[tokio::test]
async fn a_mail_failure_does_not_fail_the_sign_up() {
    let db = test_support::TestDb::new().await;
    let mut p = platform::Platform::for_tests(db.pool.clone(), settings());
    p.mailer = platform::MailTransport::Failing("smtp down".into());
    let p = std::sync::Arc::new(p);
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('beta', false, now())"#).execute(&db.pool).await.unwrap();
    assert_eq!(register(&p, signup("fan@test.local", "fan")).await.unwrap(), None);
    platform::background::settle().await;
    let users: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "User""#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(users, 1);
    let failed: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "EmailLog" WHERE "status" = 'FAILED'"#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(failed, 1);
}
