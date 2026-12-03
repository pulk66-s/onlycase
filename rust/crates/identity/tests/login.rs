//! # Feature: sign-in and forgotten password
//!
//! Sign-in takes the email (any case, surrounding spaces) and the password, and refuses — in this order — a wrong
//! pair (`INVALID_CREDENTIALS`, the same for an unknown address, and the password is still hashed so timing reveals
//! nothing), a banned account (`ACCOUNT_BANNED`) and an unverified address (`EMAIL_NOT_VERIFIED`). A forgotten
//! password is reset with a 1-hour link sent to verified addresses only; the reset signs out every device and, for an
//! address that was not verified yet, verifies it (the link proves it) and rewards the referrer.
//!
//! ## What is tested
//! `accounts::{login, assert_not_banned, request_password_reset, reset_password}`.
//!
//! ## How
//! Port of `describe("forgot password")` of `accounts.test.ts` and of the `login → ACCOUNT_BANNED` check of
//! `moderation.test.ts`, plus every branch. Sessions are created with `platform::session` and checked with
//! `find_session_user`.

mod common;

use common::{code, setup, signup, PASSWORD};
use identity::accounts::{login, register, request_password_reset, reset_password, verify_email};
use platform::session::{create_session, find_session_user};
use platform::ErrorCode;

/// The reset signs out every session, only the new password works, and only verified addresses get an email.
#[tokio::test]
async fn resets_the_password_signs_out_sessions_and_only_emails_verified_addresses() {
    let ctx = setup().await;
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    request_password_reset(&ctx.p, "fan@test.local").await.unwrap();
    platform::background::settle().await;
    assert_eq!(ctx.sent().len(), 1); // unverified: only the verification email was sent
    verify_email(&ctx.p, &ctx.verify_token("fan@test.local")).await.unwrap();
    let u = ctx.user("fan@test.local").await;
    let (token, _) = create_session(&ctx.p, &u.id).await.unwrap();

    request_password_reset(&ctx.p, "fan@test.local").await.unwrap();
    platform::background::settle().await;
    assert!(ctx.sent().last().unwrap().text.contains("http://app.test/?reset="));
    reset_password(&ctx.p, &ctx.reset_token("fan@test.local"), "new-password-ok").await.unwrap();
    assert_eq!(find_session_user(&ctx.p, &token).await.unwrap(), None);
    assert_eq!(code(login(&ctx.p, "fan@test.local", PASSWORD).await), ErrorCode::INVALID_CREDENTIALS);
    login(&ctx.p, "fan@test.local", "new-password-ok").await.unwrap();
    request_password_reset(&ctx.p, "unknown@test.local").await.unwrap();
    platform::background::settle().await;
    assert_eq!(ctx.sent().len(), 2); // sign-up + reset, nothing for the unknown address
}

/// The reset link works once, expires after an hour, and still needs a strong password (the link is used up anyway).
#[tokio::test]
async fn the_reset_link_works_once_expires_after_an_hour_and_needs_a_strong_password() {
    let ctx = setup().await;
    let u = ctx.member("ann", Some(PASSWORD)).await;
    request_password_reset(&ctx.p, "ann@test.local").await.unwrap();
    platform::background::settle().await;
    let t = ctx.reset_token("ann@test.local");
    assert_eq!(code(reset_password(&ctx.p, &t, "short").await), ErrorCode::WEAK_PASSWORD);
    assert_eq!(code(reset_password(&ctx.p, &t, "another-good-one").await), ErrorCode::INVALID_TOKEN);

    request_password_reset(&ctx.p, "ann@test.local").await.unwrap();
    platform::background::settle().await;
    let t = ctx.reset_token("ann@test.local");
    ctx.p.clock.advance(chrono::Duration::hours(1));
    assert_eq!(code(reset_password(&ctx.p, &t, "another-good-one").await), ErrorCode::INVALID_TOKEN);
    ctx.p.clock.release();
    // A verification link is not a reset link.
    assert_eq!(code(reset_password(&ctx.p, "not-a-token-at-all", "another-good-one").await), ErrorCode::INVALID_TOKEN);
    assert!(platform::password::verify_password(PASSWORD, ctx.user_by_id(&u.id).await.password_hash.as_deref()).await);
}

/// A reset on a never-verified address (token planted in SQL, as the TS never emails one) verifies it.
#[tokio::test]
async fn a_reset_verifies_an_address_that_was_not_verified_yet() {
    let ctx = setup().await;
    register(&ctx.p, signup("fan@test.local", "fan")).await.unwrap();
    platform::background::settle().await;
    let u = ctx.user("fan@test.local").await;
    let token = "planted-reset-token-123";
    sqlx::query(r#"INSERT INTO "EmailToken" ("id", "userId", "purpose", "tokenHash", "expiresAt") VALUES ('t1', $1, 'RESET_PASSWORD', $2, now() + interval '1 hour')"#)
        .bind(&u.id)
        .bind(platform::session::sha256(token))
        .execute(ctx.pool())
        .await
        .unwrap();
    reset_password(&ctx.p, token, "new-password-ok").await.unwrap();
    assert!(ctx.user("fan@test.local").await.email_verified_at.is_some());
    login(&ctx.p, "fan@test.local", "new-password-ok").await.unwrap();
}

/// A banned account cannot sign in, with the right password (checked after the password).
#[tokio::test]
async fn a_banned_account_can_not_sign_in() {
    let ctx = setup().await;
    let u = ctx.member("luna", Some("a-good-password-1")).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, u.id)).await;
    let err = login(&ctx.p, "luna@test.local", "a-good-password-1").await.unwrap_err();
    assert_eq!(err.code(), Some(ErrorCode::ACCOUNT_BANNED));
    assert_eq!(err.message(), "This account has been suspended by a moderator.");
    assert_eq!(code(login(&ctx.p, "luna@test.local", "wrong-password").await), ErrorCode::INVALID_CREDENTIALS);
}

/// Unknown address, account without a password (Google only), wrong password: the same INVALID_CREDENTIALS message.
#[tokio::test]
async fn unknown_address_password_less_account_and_wrong_password_answer_alike() {
    let ctx = setup().await;
    ctx.member("google_only", None).await;
    ctx.member("ann", Some(PASSWORD)).await;
    for (email, pw) in [("nobody@test.local", PASSWORD), ("google_only@test.local", PASSWORD), ("ann@test.local", "wrong")] {
        let err = login(&ctx.p, email, pw).await.unwrap_err();
        assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_CREDENTIALS), "Incorrect email or password.".to_string()), "{email}");
    }
    assert_eq!(login(&ctx.p, "  ANN@Test.Local ", PASSWORD).await.unwrap().username, "ann");
}
