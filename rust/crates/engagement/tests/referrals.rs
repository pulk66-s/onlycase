//! # Feature: referrals
//!
//! Every member has one stable code (8 characters of an unambiguous alphabet) and a link carrying it. A code resolves
//! to its member whatever its case, never for a banned or deleted member, never while referrals are off. The account
//! created through it remembers its referrer (the link, else the one its beta access request came through); once its
//! address is verified the referrer earns a credit, only once per referee, up to 50 referees, never when banned. One
//! credit opens any drop (not one's own) for free, idempotently.
//!
//! ## What is tested
//! `referrals::*` (src/referrals.rs). Port of `src/server/referrals.test.ts` for everything this service owns; the
//! sign-up flows that call it (register, Google, invitations) belong to the identity service and are tested there — here
//! a sign-up is simulated by writing `referredById` / `emailVerifiedAt` in SQL.
//!
//! ## How
//! The demo collection; referees created with `test-support`; flags written in SQL.

mod common;

use common::{code, setup, Ctx};
use engagement::referrals::*;
use engagement::rules::referral::{is_referral_code, MAX_REWARDED_REFERRALS, REFERRAL_CREDITS};
use platform::ErrorCode;
use test_support::{create_user, NewUser};

async fn credits(ctx: &Ctx, id: &str) -> i32 {
    ctx.scalar(&format!(r#"SELECT "referralCredits" FROM "User" WHERE "id" = '{id}'"#)).await
}

/// An account created through the referrer's link (verified or not yet).
async fn referee(ctx: &Ctx, referrer: &str, email: &str, verified: bool) -> String {
    let id = create_user(ctx.pool(), NewUser { email, username: email.split('@').next().unwrap(), email_verified: verified, ..Default::default() }).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "referredById" = '{referrer}' WHERE "id" = '{id}'"#)).await;
    id
}

/// One stable code per member, and a link carrying it on APP_URL.
#[tokio::test]
async fn every_member_gets_one_stable_code_and_link() {
    let ctx = setup().await;
    let mine = get_my_referrals(&ctx.p, &ctx.fan).await.unwrap();
    assert!(is_referral_code(&mine.code));
    let again = get_my_referrals(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(again.code, mine.code);
    assert_eq!(again.link, format!("http://app.test/?ref={}", mine.code));
    assert_eq!((again.credits, again.rewarded, again.credits_per_referral, again.max_rewarded), (0, 0, REFERRAL_CREDITS, MAX_REWARDED_REFERRALS));
    assert!(again.referees.is_empty());
}

/// Two first visits at once end up with the same code.
#[tokio::test]
async fn simultaneous_first_visits_get_the_same_code() {
    let ctx = setup().await;
    let (a, b) = tokio::join!(ensure_referral_code(&ctx.p, &ctx.fan), ensure_referral_code(&ctx.p, &ctx.fan));
    assert_eq!(a.unwrap(), b.unwrap());
}

/// Resolved whatever its case and surrounding spaces; not a code, a banned or deleted member, or referrals off: nobody.
#[tokio::test]
async fn codes_resolve_to_members_who_can_still_refer() {
    let ctx = setup().await;
    let code = get_my_referrals(&ctx.p, &ctx.fan).await.unwrap().code;
    let found = referrer_by_code(&ctx.p, Some(&format!("  {}  ", code.to_lowercase()))).await.unwrap().unwrap();
    assert_eq!((found.id.as_str(), found.username.as_str()), (ctx.fan.as_str(), "fan"));
    assert!(referrer_by_code(&ctx.p, Some("not-a-code")).await.unwrap().is_none());
    assert!(referrer_by_code(&ctx.p, None).await.unwrap().is_none());
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, ctx.fan)).await;
    assert!(referrer_by_code(&ctx.p, Some(&code)).await.unwrap().is_none());
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = NULL, "deletedAt" = now() WHERE "id" = '{}'"#, ctx.fan)).await;
    assert!(referrer_by_code(&ctx.p, Some(&code)).await.unwrap().is_none());
    ctx.exec(&format!(r#"UPDATE "User" SET "deletedAt" = NULL WHERE "id" = '{}'"#, ctx.fan)).await;
    ctx.set_flag("referrals", false).await;
    assert!(referrer_by_code(&ctx.p, Some(&code)).await.unwrap().is_none());
}

/// At sign-up: the link's referrer, else the one of the address's access request; nobody while referrals are off.
#[tokio::test]
async fn the_referrer_of_a_sign_up_comes_from_the_link_or_the_access_request() {
    let ctx = setup().await;
    let code = get_my_referrals(&ctx.p, &ctx.fan).await.unwrap().code;
    let mut conn = ctx.pool().acquire().await.unwrap();
    assert_eq!(referrer_for_signup(&ctx.p, &mut conn, "new@test.local", Some(&code)).await.unwrap().as_deref(), Some(ctx.fan.as_str()));
    assert_eq!(referrer_for_signup(&ctx.p, &mut conn, "new@test.local", None).await.unwrap(), None);
    ctx.exec(&format!(r#"INSERT INTO "AccessRequest" ("id", "email", "firstName", "lastName", "referrerId") VALUES ('ar1', 'jeanne@test.local', 'Jeanne', 'Martin', '{}')"#, ctx.fan)).await;
    assert_eq!(referrer_for_signup(&ctx.p, &mut conn, "jeanne@test.local", Some("ZZZZZZZZ")).await.unwrap().as_deref(), Some(ctx.fan.as_str()));
    ctx.set_flag("referrals", false).await;
    assert_eq!(referrer_for_signup(&ctx.p, &mut conn, "jeanne@test.local", Some(&code)).await.unwrap(), None);
}

/// Credited once the referee's address is verified, only once; listed with its credit.
#[tokio::test]
async fn the_referrer_is_credited_once_the_address_is_verified_only_once() {
    let ctx = setup().await;
    let r = referee(&ctx, &ctx.fan, "filleul@test.local", false).await;
    assert!(!reward_referral(&ctx.p, &r).await.unwrap());
    assert_eq!(credits(&ctx, &ctx.fan).await, 0);
    ctx.exec(&format!(r#"UPDATE "User" SET "emailVerifiedAt" = now() WHERE "id" = '{r}'"#)).await;
    assert!(reward_referral(&ctx.p, &r).await.unwrap());
    assert_eq!(credits(&ctx, &ctx.fan).await, REFERRAL_CREDITS);
    assert!(!reward_referral(&ctx.p, &r).await.unwrap());
    assert_eq!(credits(&ctx, &ctx.fan).await, REFERRAL_CREDITS);
    let mine = get_my_referrals(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!((mine.credits, mine.rewarded), (REFERRAL_CREDITS, 1));
    assert_eq!((mine.referees[0].username.as_str(), mine.referees[0].credits), ("filleul", Some(REFERRAL_CREDITS)));
}

/// Nothing for an account without a referrer, while referrals are off, past the cap of 50, or for a banned referrer.
#[tokio::test]
async fn no_reward_without_referrer_past_the_cap_or_for_a_banned_referrer() {
    let ctx = setup().await;
    let alone = create_user(ctx.pool(), NewUser { email: "a@test.local", username: "alone", email_verified: true, ..Default::default() }).await;
    assert!(!reward_referral(&ctx.p, &alone).await.unwrap());

    for i in 0..MAX_REWARDED_REFERRALS {
        let o = create_user(ctx.pool(), NewUser { email: &format!("o{i}@test.local"), username: &format!("o{i}"), ..Default::default() }).await;
        ctx.exec(&format!(r#"INSERT INTO "Referral" ("id", "referrerId", "refereeId", "credits") VALUES ('r{i}', '{}', '{o}', 1)"#, ctx.fan)).await;
    }
    let late = referee(&ctx, &ctx.fan, "late@test.local", true).await;
    assert!(!reward_referral(&ctx.p, &late).await.unwrap());
    assert_eq!(credits(&ctx, &ctx.fan).await, 0);

    ctx.exec(r#"DELETE FROM "Referral""#).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, ctx.fan)).await;
    assert!(!reward_referral(&ctx.p, &late).await.unwrap());
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = NULL WHERE "id" = '{}'"#, ctx.fan)).await;
    ctx.set_flag("referrals", false).await;
    assert!(!reward_referral(&ctx.p, &late).await.unwrap());
}

/// Two referees verified at once can't both take the last rewarded place.
#[tokio::test]
async fn the_last_place_goes_to_one_referee_only() {
    let ctx = setup().await;
    for i in 0..MAX_REWARDED_REFERRALS - 1 {
        let o = create_user(ctx.pool(), NewUser { email: &format!("o{i}@test.local"), username: &format!("o{i}"), ..Default::default() }).await;
        ctx.exec(&format!(r#"INSERT INTO "Referral" ("id", "referrerId", "refereeId", "credits") VALUES ('r{i}', '{}', '{o}', 1)"#, ctx.fan)).await;
    }
    let a = referee(&ctx, &ctx.fan, "a@test.local", true).await;
    let b = referee(&ctx, &ctx.fan, "b@test.local", true).await;
    let (ra, rb) = tokio::join!(reward_referral(&ctx.p, &a), reward_referral(&ctx.p, &b));
    assert_eq!([ra.unwrap(), rb.unwrap()].iter().filter(|x| **x).count(), 1);
    assert_eq!(credits(&ctx, &ctx.fan).await, 1);
}

/// Deleted referees are not listed.
#[tokio::test]
async fn deleted_referees_are_not_listed() {
    let ctx = setup().await;
    let r = referee(&ctx, &ctx.fan, "gone@test.local", true).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "deletedAt" = now() WHERE "id" = '{r}'"#)).await;
    assert!(get_my_referrals(&ctx.p, &ctx.fan).await.unwrap().referees.is_empty());
}

/* ---------- opening with referral credits ---------- */

async fn with_credits(ctx: &Ctx, n: i32) {
    ctx.exec(&format!(r#"UPDATE "User" SET "referralCredits" = {n} WHERE "id" = '{}'"#, ctx.fan)).await;
}

/// Any drop opens for free with credits, debited; a replay returns the same draws without using more.
#[tokio::test]
async fn credits_open_any_drop_for_free() {
    let ctx = setup().await;
    with_credits(&ctx, 3).await;
    let slug = ctx.demo.case_slug.clone();
    let r = open_with_referral_credits(&ctx.p, &ctx.fan, &slug, 2, "ref-open-1").await.unwrap();
    assert_eq!((r.result.openings.len(), r.credits), (2, 1));
    let again = open_with_referral_credits(&ctx.p, &ctx.fan, &slug, 2, "ref-open-1").await.unwrap();
    assert_eq!(again.result.openings.iter().map(|o| &o.photo.id).collect::<Vec<_>>(), r.result.openings.iter().map(|o| &o.photo.id).collect::<Vec<_>>());
    assert_eq!(credits(&ctx, &ctx.fan).await, 1);
    assert_eq!(ctx.count("Purchase", r#""amountCents" = 0 AND "provider" = 'referral' AND "status" = 'FULFILLED'"#).await, 1);
}

/// More than the credits left, one's own drop, a self-exclusion, an unknown or unavailable drop, a bad quantity or key,
/// no client seed, a key reused for another drop.
#[tokio::test]
async fn credit_openings_are_refused_when_they_must_be() {
    let ctx = setup().await;
    with_credits(&ctx, 3).await;
    let slug = ctx.demo.case_slug.clone();
    assert_eq!(code(open_with_referral_credits(&ctx.p, &ctx.fan, &slug, 4, "ref-open-2").await), ErrorCode::NO_CREDITS);
    let creator = ctx.demo.creator_user_id.clone();
    ctx.exec(&format!(r#"UPDATE "User" SET "referralCredits" = 1 WHERE "id" = '{creator}'"#)).await;
    ctx.eco().set_client_seed(&creator, "seed-lea").await.unwrap();
    assert_eq!(code(open_with_referral_credits(&ctx.p, &creator, &slug, 1, "ref-open-3").await), ErrorCode::OWN_CASE);
    assert_eq!(code(open_with_referral_credits(&ctx.p, &ctx.fan, "nope", 1, "ref-open-5").await), ErrorCode::NOT_FOUND);
    ctx.exec(r#"UPDATE "Series" SET "status" = 'SUSPENDED'"#).await;
    assert_eq!(code(open_with_referral_credits(&ctx.p, &ctx.fan, &slug, 1, "ref-open-6").await), ErrorCode::CASE_UNAVAILABLE);
    ctx.exec(r#"UPDATE "Series" SET "status" = 'LIVE'"#).await;
    assert_eq!(code(open_with_referral_credits(&ctx.p, &ctx.fan, &slug, 11, "ref-open-7").await), ErrorCode::INVALID_QUANTITY);
    assert_eq!(code(open_with_referral_credits(&ctx.p, &ctx.fan, &slug, 1, "short").await), ErrorCode::IDEMPOTENCY_CONFLICT);
    let other = ctx.other_creator("_o").await;
    open_with_referral_credits(&ctx.p, &ctx.fan, &slug, 1, "ref-open-8").await.unwrap();
    assert_eq!(code(open_with_referral_credits(&ctx.p, &ctx.fan, &other.case_slug, 1, "ref-open-8").await), ErrorCode::IDEMPOTENCY_CONFLICT);
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '1 day' WHERE "id" = '{}'"#, ctx.fan)).await;
    assert_eq!(code(open_with_referral_credits(&ctx.p, &ctx.fan, &slug, 1, "ref-open-4").await), ErrorCode::SELF_EXCLUDED);
    ctx.exec(&format!(r#"UPDATE "ServerSeed" SET "clientSeed" = NULL WHERE "userId" = '{}'"#, ctx.fan)).await;
    assert_eq!(code(open_with_referral_credits(&ctx.p, &ctx.fan, &slug, 1, "ref-open-9").await), ErrorCode::CLIENT_SEED_REQUIRED);
}
