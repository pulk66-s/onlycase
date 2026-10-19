//! # Feature: kill switches and rate limiting
//!
//! Admins can switch features off live (flags in `FeatureFlag`, on by default, cached 3 s). Rate limits are counted in
//! the database, so they hold across instances and services, and stay exact under concurrency (advisory lock per key).
//!
//! ## What is tested
//! `Flags` (src/flags.rs) and `Economy::rate_limit` (src/ratelimit.rs).
//!
//! ## How
//! Flags are written in SQL and the cache reset; rate limit hits are aged in SQL to leave the window; concurrency with
//! ten spawned calls on a limit of four.

mod common;

use std::time::Duration;

use common::{code, setup};
use economy::{ErrorCode, Flag};

/// Without a row a flag is on; switched off in the database, `require` refuses with FEATURE_DISABLED; other flags are untouched.
#[tokio::test]
async fn flags_default_to_on_and_follow_the_database() {
    let ctx = setup().await;
    assert!(ctx.eco.flags().is_enabled(Flag::Purchases).await.unwrap());
    ctx.set_flag("purchases", false).await;
    assert_eq!(code(ctx.eco.flags().require(Flag::Purchases).await), ErrorCode::FEATURE_DISABLED);
    assert!(ctx.eco.flags().is_enabled(Flag::Craft).await.unwrap());
}

/// 3 hits allowed per minute: the 4th is RATE_LIMITED, another key is independent, and hits older than the window no longer count.
#[tokio::test]
async fn rate_limit_refuses_beyond_the_maximum_within_the_window() {
    let ctx = setup().await;
    for _ in 0..3 {
        ctx.eco.rate_limit("test:key", 3, Duration::from_secs(60)).await.unwrap();
    }
    assert_eq!(code(ctx.eco.rate_limit("test:key", 3, Duration::from_secs(60)).await), ErrorCode::RATE_LIMITED);
    assert!(ctx.eco.rate_limit("test:other", 3, Duration::from_secs(60)).await.is_ok());
    // Hits older than the window no longer count.
    ctx.exec(r#"UPDATE "RateLimitHit" SET "at" = "at" - interval '2 minutes'"#).await;
    assert!(ctx.eco.rate_limit("test:key", 3, Duration::from_secs(60)).await.is_ok());
}

/// Ten simultaneous hits on a limit of four: exactly four pass.
#[tokio::test]
async fn rate_limit_holds_under_concurrency() {
    let ctx = setup().await;
    let tasks: Vec<_> = (0..10)
        .map(|_| {
            let eco = ctx.eco.clone();
            tokio::spawn(async move { eco.rate_limit("test:race", 4, Duration::from_secs(60)).await.is_ok() })
        })
        .collect();
    let mut ok = 0;
    for t in tasks {
        ok += t.await.unwrap() as usize;
    }
    assert_eq!(ok, 4);
}
