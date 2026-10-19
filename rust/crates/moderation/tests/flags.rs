//! # Feature: switching features on and off from the admin panel
//!
//! A flag without a row keeps its default (on). An admin switch takes effect at once (the guard refuses with 503
//! FEATURE_DISABLED while off) and is journaled TOGGLE_FLAG with "on"/"off" — only when the value really changes.
//! Switching age verification off lets a member without a verified age buy.
//!
//! ## What is tested
//! The admin side of the flags used by the routes of this crate (`platform::flags::Flags::{set, list, state, require}`)
//! — the tests of `src/server/flags.test.ts` (except the Google sign-up one, which belongs to the identity crate).
//!
//! ## How
//! A plain ADMIN account; journal rows read in SQL; the purchase goes through the economy crate.

mod common;

use common::setup;
use platform::{ErrorCode, Flag};

/// Without a row, a flag is on.
#[tokio::test]
async fn uses_the_default_when_nothing_is_stored() {
    let ctx = setup().await;
    ctx.p.flags.set(&ctx.admin, Flag::Messaging, true, ctx.p.now()).await.unwrap();
    assert!(ctx.p.flags.is_enabled(Flag::Signups).await.unwrap());
}

/// Off: the state says so and the guard refuses (503); on again: the guard passes.
#[tokio::test]
async fn switches_live_the_guard_refuses_while_off_and_passes_again_once_on() {
    let ctx = setup().await;
    let f = &ctx.p.flags;
    f.set(&ctx.admin, Flag::Craft, false, ctx.p.now()).await.unwrap();
    assert!(f.state().await.unwrap().contains(&(Flag::Craft, false)));
    let err = f.require(Flag::Craft).await.unwrap_err();
    assert_eq!((err.code(), err.code().unwrap().status()), (Some(ErrorCode::FEATURE_DISABLED), 503));
    f.set(&ctx.admin, Flag::Craft, true, ctx.p.now()).await.unwrap();
    assert!(f.require(Flag::Craft).await.is_ok());
}

/// A member without a verified age is refused AGE_NOT_VERIFIED, then can buy once age verification is off.
#[tokio::test]
async fn lets_a_member_without_a_verified_age_buy_once_age_verification_is_switched_off() {
    let ctx = setup().await;
    let user = test_support::create_user(ctx.pool(), test_support::NewUser { email: "b@x.fr", username: "b", withdrawal_waived: true, ..Default::default() }).await;
    let eco = economy::Economy::new(ctx.p.clone());
    eco.set_client_seed(&user, "age-seed").await.unwrap();
    let buy = |key: &'static str| {
        let (eco, user) = (eco.clone(), user.clone());
        async move {
            eco.create_purchase(economy::purchases::CreatePurchase { user_id: &user, case_slug: "golden-hour", quantity: 1, idempotency_key: key, provider: "mock" }).await
        }
    };
    assert_eq!(buy("age-key-001").await.unwrap_err().code(), Some(ErrorCode::AGE_NOT_VERIFIED));
    ctx.p.flags.set(&ctx.admin, Flag::AgeVerification, false, ctx.p.now()).await.unwrap();
    assert_eq!(buy("age-key-002").await.unwrap().status, "PENDING");
}

/// off, off, on → two journal entries "off" then "on".
#[tokio::test]
async fn journals_only_real_changes() {
    let ctx = setup().await;
    let f = &ctx.p.flags;
    let t0 = ctx.p.now();
    f.set(&ctx.admin, Flag::Studio, false, t0).await.unwrap();
    f.set(&ctx.admin, Flag::Studio, false, t0 + chrono::Duration::seconds(1)).await.unwrap();
    f.set(&ctx.admin, Flag::Studio, true, t0 + chrono::Duration::seconds(2)).await.unwrap();
    let notes: Vec<Option<String>> =
        sqlx::query_scalar(r#"SELECT "note" FROM "ModerationLog" WHERE "action" = 'TOGGLE_FLAG' ORDER BY "createdAt""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(notes, vec![Some("off".to_string()), Some("on".to_string())]);
}
