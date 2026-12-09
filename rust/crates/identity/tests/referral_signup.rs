//! # Feature: a referral is remembered at sign-up and rewarded once the address is proven
//!
//! A new member who came through a referral link (`oc_ref` cookie) is linked to the referrer at sign-up. The referrer
//! earns their credits only once the address is verified: by the email link, at once for a Google sign-up (Google
//! verified it) or for a beta invitation (the link proved it). An unknown code is ignored. During the closed beta the
//! code travels with the access request, so the invitation opened elsewhere (without the cookie) still credits them.
//!
//! ## What is tested
//! The referral steps of `accounts::{register, verify_email, login_with_google, reset_password}` and of
//! `access_requests::request_access` (the rules themselves are engagement's, tested there).
//!
//! ## How
//! Port of the end-to-end tests of `referrals.test.ts` that go through sign-up; credits read in SQL.

mod common;

use common::{settings, setup, setup_with, signup};
use engagement::rules::referral::REFERRAL_CREDITS;
use identity::access_requests::{decide_access_request, list_access_requests, request_access, AccessInput};
use identity::accounts::{login_with_google, register, verify_email, GoogleProfile, SignUp};

async fn referrer(ctx: &common::Ctx) -> (String, String) {
    let u = ctx.member("parrain", None).await;
    let code = engagement::referrals::ensure_referral_code(&ctx.p, &u.id).await.unwrap();
    (u.id, code)
}

async fn credits(ctx: &common::Ctx, id: &str) -> i32 {
    ctx.user_by_id(id).await.referral_credits
}

/// The referrer is remembered at sign-up and credited once the address is verified, only once.
#[tokio::test]
async fn remembers_the_referrer_at_sign_up_and_credits_them_once_verified() {
    let ctx = setup().await;
    let (referrer_id, code) = referrer(&ctx).await;
    register(&ctx.p, SignUp { referral_code: Some(&code), ..signup("filleul@test.local", "filleul") }).await.unwrap();
    platform::background::settle().await;
    let referee = ctx.user("filleul@test.local").await;
    assert_eq!(referee.referred_by_id.as_deref(), Some(referrer_id.as_str()));
    assert_eq!(credits(&ctx, &referrer_id).await, 0);
    verify_email(&ctx.p, &ctx.verify_token("filleul@test.local")).await.unwrap();
    assert_eq!(credits(&ctx, &referrer_id).await, REFERRAL_CREDITS);
    assert!(!engagement::referrals::reward_referral(&ctx.p, &referee.id).await.unwrap());
    assert_eq!(credits(&ctx, &referrer_id).await, REFERRAL_CREDITS);
}

/// An unknown code is ignored; no code, no referrer.
#[tokio::test]
async fn ignores_an_unknown_code_and_a_sign_up_without_a_code() {
    let ctx = setup().await;
    referrer(&ctx).await;
    register(&ctx.p, SignUp { referral_code: Some("ZZZZZZZZ"), ..signup("a@test.local", "aaa") }).await.unwrap();
    platform::background::settle().await;
    register(&ctx.p, signup("b@test.local", "bbb")).await.unwrap();
    platform::background::settle().await;
    assert_eq!(ctx.count("User", r#""referredById" IS NOT NULL"#).await, 0);
}

/// A Google sign-up rewards at once.
#[tokio::test]
async fn rewards_a_google_sign_up_at_once() {
    let ctx = setup().await;
    let (referrer_id, code) = referrer(&ctx).await;
    let g = GoogleProfile { sub: "g-1".into(), email: "g@test.local".into(), email_verified: true, name: Some("Gigi".into()) };
    login_with_google(&ctx.p, &g, true, Some(&code)).await.unwrap();
    assert_eq!(credits(&ctx, &referrer_id).await, REFERRAL_CREDITS);
}

/// Linking Google to a never-verified referred account verifies it, and rewards then.
#[tokio::test]
async fn linking_google_to_an_unverified_referred_account_rewards_the_referrer() {
    let ctx = setup().await;
    let (referrer_id, code) = referrer(&ctx).await;
    register(&ctx.p, SignUp { referral_code: Some(&code), ..signup("late@test.local", "late") }).await.unwrap();
    platform::background::settle().await;
    let g = GoogleProfile { sub: "g-9".into(), email: "late@test.local".into(), email_verified: true, name: None };
    login_with_google(&ctx.p, &g, false, None).await.unwrap();
    assert_eq!(credits(&ctx, &referrer_id).await, REFERRAL_CREDITS);
}

/// During the closed beta the code is kept with the access request; the invitation (opened without the cookie)
/// credits the referrer.
#[tokio::test]
async fn keeps_the_referrer_with_the_access_request_and_rewards_them_when_the_invitation_creates_the_account() {
    let ctx = setup_with(settings()).await; // `beta` flag on
    let (referrer_id, code) = referrer(&ctx).await;
    request_access(&ctx.p, AccessInput { email: "Jeanne@Test.local", first_name: "Jeanne", last_name: "Martin", username: "jeanne", creator: false, message: None, locale: None, referral_code: Some(&code) }).await.unwrap();
    let pending = list_access_requests(&ctx.p, "PENDING").await.unwrap();
    assert_eq!(pending[0].referred_by.as_deref(), Some("parrain"));
    decide_access_request(&ctx.p, &pending[0].id, true, None).await.unwrap();
    let token = ctx.invite_token("jeanne@test.local");
    register(&ctx.p, SignUp { invite_token: Some(&token), ..signup("", "jeanne") }).await.unwrap();
    platform::background::settle().await;
    assert_eq!(ctx.user("jeanne@test.local").await.referred_by_id.as_deref(), Some(referrer_id.as_str()));
    assert_eq!(credits(&ctx, &referrer_id).await, REFERRAL_CREDITS);
}
