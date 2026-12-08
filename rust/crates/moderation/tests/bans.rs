//! # Feature: banning and unbanning accounts
//!
//! A ban revokes every session and API token, closes the member's pending trades, switches creator mode off (cases off sale, live
//! and archived collections suspended) and records the reason. Moderators cannot be banned, nor can a moderator ban
//! themself; banning an already banned account changes nothing. Lifting a ban reopens the account but leaves the
//! suspended collections suspended (they are restored one by one after review).
//!
//! ## What is tested
//! `ban_user`, `ban_user_tx`, `unban_user`, `decide_on_photo(BanCreator)`, `search_users` without a query
//! (src/moderation.rs), and the effect on sign-in through `platform::auth::current_user`.
//!
//! ## How
//! A real session token for the creator, a pending trade involving them, then the ban; rows read back in SQL. The
//! TypeScript test checks `login()` → ACCOUNT_BANNED (identity crate); here the equivalent observable is that the
//! session is gone and the account no longer counts as signed in.

mod common;

use axum::http::HeaderMap;
use common::{count, scalar, set, setup};
use moderation::moderation::{ban_user, decide_on_photo, list_moderation_log, report_photo, restore_series, search_users, unban_user, PhotoDecision};
use platform::ErrorCode;

fn code<T: std::fmt::Debug>(r: platform::Result<T>) -> ErrorCode {
    r.unwrap_err().code().expect("an app error")
}

fn cookie(token: &str) -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert("cookie", format!("oc_session={token}").parse().unwrap());
    h
}

/// The port of "bans the creator": sessions revoked, collections suspended, creator off, restore refused while banned,
/// banned list, then unban and restore; the journal holds BAN_USER, UNBAN_USER, SUSPEND_SERIES, RESTORE_SERIES,
/// HIDE_PHOTO.
#[tokio::test]
async fn bans_the_creator_then_unban_reopens_the_account() {
    let ctx = setup().await;
    let p = &ctx.p;
    let creator = ctx.demo.creator_user_id.clone();
    let token = ctx.session_for(&creator).await;
    assert!(platform::auth::current_user(p, &cookie(&token)).await.unwrap().is_some());
    report_photo(p, &ctx.fans[0], &ctx.photo, "ILLEGAL", None).await.unwrap();
    decide_on_photo(p, &ctx.admin, &ctx.photo, PhotoDecision::BanCreator, Some("illegal content"), Some("f")).await.unwrap();

    let (banned_at, reason): (Option<chrono::NaiveDateTime>, Option<String>) =
        sqlx::query_as(r#"SELECT "bannedAt", "banReason" FROM "User" WHERE "id" = $1"#).bind(&creator).fetch_one(ctx.pool()).await.unwrap();
    assert!(banned_at.is_some());
    assert_eq!(reason.as_deref(), Some("illegal content"));
    assert!(platform::session::find_session_user(p, &token).await.unwrap().is_none());
    assert!(platform::auth::current_user(p, &cookie(&token)).await.unwrap().is_none());
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    assert!(!scalar::<bool>(ctx.pool(), r#"SELECT "active" FROM "Creator""#).await);
    assert!(!scalar::<bool>(ctx.pool(), r#"SELECT "active" FROM "Case""#).await);
    assert_eq!(code(restore_series(p, &ctx.admin, &ctx.demo.series_id, None).await), ErrorCode::INVALID_INPUT);

    assert_eq!(search_users(p, "", true, 0).await.unwrap().users.iter().map(|u| u.username.as_str()).collect::<Vec<_>>(), vec!["lunarivera"]);
    unban_user(p, &ctx.admin, &creator, None).await.unwrap();
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "User" WHERE "id" = '{creator}' AND "bannedAt" IS NULL AND "banReason" IS NULL"#)).await, 1);
    assert_eq!(ctx.series_status().await, "SUSPENDED", "a lifted ban leaves the collections suspended");
    restore_series(p, &ctx.admin, &ctx.demo.series_id, None).await.unwrap();
    let actions: Vec<String> = list_moderation_log(p).await.unwrap().into_iter().map(|l| l.action).collect();
    for a in ["BAN_USER", "UNBAN_USER", "SUSPEND_SERIES", "RESTORE_SERIES", "HIDE_PHOTO"] {
        assert!(actions.contains(&a.to_string()), "{a}");
    }
}

/// A moderator cannot be banned ("Moderators cannot be banned."), nor ban themself; an unknown account is NOT_FOUND.
#[tokio::test]
async fn never_bans_a_moderator_or_oneself() {
    let ctx = setup().await;
    let other = common::member(ctx.pool(), "admin2").await;
    set(ctx.pool(), &format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{other}'"#)).await;
    let err = ban_user(&ctx.p, &ctx.admin, &other, None).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::FORBIDDEN), "Moderators cannot be banned.".to_string()));
    assert_eq!(code(ban_user(&ctx.p, &ctx.admin, &ctx.admin, None).await), ErrorCode::FORBIDDEN);
    assert_eq!(code(ban_user(&ctx.p, &ctx.admin, "unknown", None).await), ErrorCode::NOT_FOUND);
    // A non-admin acting on themself gets the "yourself" refusal.
    let err = ban_user(&ctx.p, &ctx.fans[0], &ctx.fans[0], None).await.unwrap_err();
    assert_eq!(err.message(), "You cannot ban yourself.");
}

/// Banning a plain member: their pending trades are cancelled; a second ban changes nothing (reason kept, one journal
/// entry). The reason is trimmed and cut at 300 characters; an empty one is stored as null.
#[tokio::test]
async fn ban_closes_pending_trades_and_is_idempotent() {
    let ctx = setup().await;
    let (a, b) = (&ctx.fans[0], &ctx.fans[1]);
    set(ctx.pool(), &format!(r#"INSERT INTO "TradeOffer" ("id", "senderId", "recipientId", "expiresAt") VALUES ('t1', '{a}', '{b}', now() + interval '1 day')"#)).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "TradeOffer" ("id", "senderId", "recipientId", "expiresAt") VALUES ('t2', '{b}', '{a}', now() + interval '1 day')"#)).await;
    ban_user(&ctx.p, &ctx.admin, a, Some(&format!("  {}  ", "x".repeat(350)))).await.unwrap();
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "TradeOffer" WHERE "status" = 'CANCELLED' AND "closedAt" IS NOT NULL"#).await, 2);
    let reason: String = scalar(ctx.pool(), &format!(r#"SELECT "banReason" FROM "User" WHERE "id" = '{a}'"#)).await;
    assert_eq!(reason.len(), 300);
    ban_user(&ctx.p, &ctx.admin, a, Some("again")).await.unwrap();
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = 'BAN_USER'"#).await, 1);
    assert_eq!(scalar::<String>(ctx.pool(), &format!(r#"SELECT "banReason" FROM "User" WHERE "id" = '{a}'"#)).await.len(), 300);
    ban_user(&ctx.p, &ctx.admin, b, Some("   ")).await.unwrap();
    assert_eq!(scalar::<Option<String>>(ctx.pool(), &format!(r#"SELECT "banReason" FROM "User" WHERE "id" = '{b}'"#)).await, None);
}

/// A ban revokes the member's API (MCP) tokens with their sessions, like `banUserTx`.
#[tokio::test]
async fn ban_revokes_api_tokens() {
    let ctx = setup().await;
    let (a, b) = (&ctx.fans[0], &ctx.fans[1]);
    for (id, user) in [("tok-a", a), ("tok-b", b)] {
        set(ctx.pool(), &format!(r#"INSERT INTO "ApiToken" ("id", "userId", "name", "tokenHash", "scopes", "expiresAt") VALUES ('{id}', '{user}', 't', '{id}-hash', ARRAY['read'], now() + interval '1 day')"#)).await;
    }
    ban_user(&ctx.p, &ctx.admin, a, None).await.unwrap();
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "ApiToken" WHERE "userId" = '{a}'"#)).await, 0);
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "ApiToken" WHERE "userId" = '{b}'"#)).await, 1);
}

/// Only LIVE and ARCHIVED collections of a banned creator are suspended (drafts and those in review stay as they are).
#[tokio::test]
async fn ban_suspends_only_public_collections() {
    let ctx = setup().await;
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'IN_REVIEW'"#).await;
    ban_user(&ctx.p, &ctx.admin, &ctx.demo.creator_user_id, None).await.unwrap();
    assert_eq!(ctx.series_status().await, "IN_REVIEW");
    assert!(!scalar::<bool>(ctx.pool(), r#"SELECT "active" FROM "Case""#).await);
}

/// Unbanning an account that is not banned (or unknown) is NOT_FOUND.
#[tokio::test]
async fn unban_needs_a_banned_account() {
    let ctx = setup().await;
    assert_eq!(code(unban_user(&ctx.p, &ctx.admin, &ctx.fans[0], None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(unban_user(&ctx.p, &ctx.admin, "unknown", None).await), ErrorCode::NOT_FOUND);
}
