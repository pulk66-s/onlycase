//! # Feature: what moderators look up
//!
//! The admin list of every account, newest first, 50 per page (`skip`), with how many match in all; narrowed by
//! username or email (case-insensitive substring, like Prisma's `contains` + `insensitive`, `%` and `_` included as
//! wildcards; query trimmed and cut at 60) and/or to the banned accounts (latest ban first). Each hit shows its role,
//! ban, verified / deleted / demo state, creation date, how many reports it made, and its public collections.
//! Also the takedowns (suspended collections, hidden photos), the counters of the moderation panel and the journal.
//!
//! ## What is tested
//! `search_users`, `list_takedowns`, `moderation_counts`, `list_moderation_log` (src/moderation.rs).
//!
//! ## How
//! Rows written in SQL; results compared field by field.

mod common;

use common::{set, setup};
use moderation::moderation::{list_moderation_log, list_takedowns, moderation_counts, report_photo, search_users};

fn names(page: &moderation::moderation::UsersPage) -> Vec<String> {
    page.users.iter().map(|u| u.username.clone()).collect()
}

/// Accounts get distinct creation dates, oldest first: the creator, then admin, fan0, fan1, fan2.
async fn spread_creation_dates(ctx: &common::Ctx) {
    set(ctx.pool(), r#"UPDATE "User" u SET "createdAt" = '2026-01-01'::timestamp + (r.n * interval '1 hour') FROM (SELECT "id", row_number() OVER (ORDER BY "username" = 'lunarivera' DESC, "username") AS n FROM "User") r WHERE r."id" = u."id""#).await;
}

/// Every account, newest first; narrowed by username or email in any case (trimmed query); with the total.
#[tokio::test]
async fn lists_every_account_newest_first_and_searches_case_insensitively() {
    let ctx = setup().await;
    spread_creation_dates(&ctx).await;
    let p = &ctx.p;
    let all = search_users(p, "", false, 0).await.unwrap();
    assert_eq!(names(&all), vec!["fan2", "fan1", "fan0", "admin", "lunarivera"]);
    assert_eq!(all.total, 5);
    let fans = search_users(p, "  FAN ", false, 0).await.unwrap();
    assert_eq!((names(&fans), fans.total), (vec!["fan2".to_string(), "fan1".into(), "fan0".into()], 3));
    assert_eq!(names(&search_users(p, "onlycase.local", false, 0).await.unwrap()), vec!["lunarivera"]);
}

/// 50 accounts per page; `skip` gives the next page (a negative skip counts as 0); the total counts them all.
#[tokio::test]
async fn pages_of_fifty_with_skip() {
    let ctx = setup().await;
    for i in 0..55 {
        common::member(ctx.pool(), &format!("bulk{i:02}")).await;
    }
    let first = search_users(&ctx.p, "bulk", false, 0).await.unwrap();
    assert_eq!((first.users.len(), first.total), (50, 55));
    let next = search_users(&ctx.p, "bulk", false, 50).await.unwrap();
    assert_eq!((next.users.len(), next.total), (5, 55));
    assert!(next.users.iter().all(|u| !first.users.iter().any(|f| f.id == u.id)));
    assert_eq!(search_users(&ctx.p, "bulk", false, -3).await.unwrap().users.len(), 50);
}

/// `%` and `_` are wildcards, as in the SQL Prisma generates (no escaping).
#[tokio::test]
async fn percent_and_underscore_are_wildcards() {
    let ctx = setup().await;
    assert_eq!(names(&search_users(&ctx.p, "f_n1", false, 0).await.unwrap()), vec!["fan1"]);
    assert_eq!(names(&search_users(&ctx.p, "a%n2", false, 0).await.unwrap()), vec!["fan2"]);
}

/// Only the first 60 characters of the query count.
#[tokio::test]
async fn the_query_is_cut_at_60_characters() {
    let ctx = setup().await;
    let q = format!("fan0{}", "z".repeat(56)); // exactly 60: no match
    assert!(search_users(&ctx.p, &q, false, 0).await.unwrap().users.is_empty());
    assert_eq!(moderation::moderation::search_query(&format!("{q}xyz")), q);
}

/// A hit carries its role, ban and reason, verified / deleted / demo state, creation date, reports made, and a
/// creator's non-draft collections.
#[tokio::test]
async fn a_hit_shows_the_account_state_and_its_public_collections() {
    let ctx = setup().await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    let fan = &search_users(&ctx.p, "fan0", false, 0).await.unwrap().users[0];
    assert_eq!((fan.role.as_str(), fan.banned, fan.reports_made, fan.creator.is_none(), fan.demo, fan.deleted), ("USER", false, 1, true, false, false));
    let luna = &search_users(&ctx.p, "luna", false, 0).await.unwrap().users[0];
    assert!(luna.demo, "an @onlycase.local address is a demo account");
    let creator = luna.creator.as_ref().unwrap();
    assert_eq!(creator.handle, "lunarivera");
    assert_eq!(creator.series.iter().map(|s| (s.slug.as_str(), s.status.as_str())).collect::<Vec<_>>(), vec![("golden-hour", "LIVE")]);
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'DRAFT'"#).await;
    assert!(search_users(&ctx.p, "luna", false, 0).await.unwrap().users[0].creator.as_ref().unwrap().series.is_empty());
    set(ctx.pool(), &format!(r#"UPDATE "User" SET "emailVerifiedAt" = NULL, "deletedAt" = now() WHERE "id" = '{}'"#, ctx.fans[0])).await;
    let gone = &search_users(&ctx.p, "fan0", false, 0).await.unwrap().users[0];
    assert_eq!((gone.verified, gone.deleted), (false, true));
    // Same keys, in the order of the TS object.
    let text = serde_json::to_string(fan).unwrap();
    let keys = ["id", "username", "email", "role", "banned", "banReason", "verified", "deleted", "demo", "createdAt", "reportsMade", "creator"];
    let at: Vec<usize> = keys.iter().map(|k| text.find(&format!("\"{k}\":")).unwrap_or_else(|| panic!("{k}"))).collect();
    assert!(at.windows(2).all(|w| w[0] < w[1]), "{text}");
    assert!(serde_json::to_value(fan).unwrap()["createdAt"].as_str().unwrap().ends_with('Z'));
}

/// `banned`: only the banned accounts, most recent ban first (with the query still applying).
#[tokio::test]
async fn the_banned_filter_lists_the_banned_accounts_latest_first() {
    let ctx = setup().await;
    assert!(search_users(&ctx.p, "", true, 0).await.unwrap().users.is_empty());
    set(ctx.pool(), &format!(r#"UPDATE "User" SET "bannedAt" = now() - interval '2 days', "banReason" = 'old' WHERE "id" = '{}'"#, ctx.fans[0])).await;
    set(ctx.pool(), &format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, ctx.fans[1])).await;
    let banned = search_users(&ctx.p, "   ", true, 0).await.unwrap();
    assert_eq!(banned.users.iter().map(|u| (u.username.as_str(), u.banned)).collect::<Vec<_>>(), vec![("fan1", true), ("fan0", true)]);
    assert_eq!((banned.users[1].ban_reason.as_deref(), banned.total), (Some("old"), 2));
    assert_eq!(names(&search_users(&ctx.p, "fan0", true, 0).await.unwrap()), vec!["fan0"]);
}

/// Takedowns: suspended collections (with creator handle) and hidden photos (label `#n title`, collection title).
#[tokio::test]
async fn lists_the_takedowns() {
    let ctx = setup().await;
    let empty = list_takedowns(&ctx.p, &ctx.admin).await.unwrap();
    assert!(empty.series.is_empty() && empty.photos.is_empty());
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'SUSPENDED'"#).await;
    set(ctx.pool(), &format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{}'"#, ctx.photo)).await;
    set(ctx.pool(), &format!(r#"UPDATE "Photo" SET "hiddenAt" = now() + interval '1 minute' WHERE "id" = '{}'"#, ctx.other_photo)).await;
    let t = list_takedowns(&ctx.p, &ctx.admin).await.unwrap();
    assert_eq!(t.series.iter().map(|s| (s.title.as_str(), s.creator.as_str())).collect::<Vec<_>>(), vec![("Golden Hour", "lunarivera")]);
    assert_eq!(t.photos.iter().map(|p| (p.label.as_str(), p.series.as_str())).collect::<Vec<_>>(), vec![("#2 Balcony", "Golden Hour"), ("#1 Morning coffee", "Golden Hour")]);
}

/// The six counters of the panel.
#[tokio::test]
async fn counts_what_is_waiting_and_what_is_taken_down() {
    let ctx = setup().await;
    let c = moderation_counts(&ctx.p).await.unwrap();
    assert_eq!((c.open_photos, c.hidden_photos, c.suspended_series, c.banned_users, c.open_messages, c.pending_series), (0, 0, 0, 0, 0, 0));
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "MINOR", None).await.unwrap();
    set(ctx.pool(), &format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, ctx.fans[2])).await;
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'SUSPENDED'"#).await;
    let (a, b) = (&ctx.fans[0], &ctx.demo.creator_id);
    set(ctx.pool(), &format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('c1', '{a}', '{b}')"#)).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "MessageReport" ("id", "reporterId", "reportedUserId", "conversationId", "reason") VALUES ('m1', '{a}', '{}', 'c1', 'SPAM')"#, ctx.demo.creator_user_id)).await;
    let c = moderation_counts(&ctx.p).await.unwrap();
    assert_eq!((c.open_photos, c.hidden_photos, c.suspended_series, c.banned_users, c.open_messages, c.pending_series), (1, 1, 1, 1, 1, 0));
    let json = serde_json::to_value(&c).unwrap();
    for k in ["openPhotos", "hiddenPhotos", "suspendedSeries", "bannedUsers", "openMessages", "pendingSeries"] {
        assert!(json.get(k).is_some(), "{k}");
    }
}

/// The journal: newest first, at most 100, `by` = the admin's username or "system", ISO dates.
#[tokio::test]
async fn the_journal_lists_the_latest_100_entries() {
    let ctx = setup().await;
    for i in 0..105 {
        set(ctx.pool(), &format!(
            r#"INSERT INTO "ModerationLog" ("id", "adminId", "action", "targetType", "targetId", "targetLabel", "createdAt") VALUES ('l{i:03}', {}, 'HIDE_PHOTO', 'photo', 'x', 'label {i}', now() + interval '{i} seconds')"#,
            if i % 2 == 0 { format!("'{}'", ctx.admin) } else { "NULL".into() }
        )).await;
    }
    let log = list_moderation_log(&ctx.p).await.unwrap();
    assert_eq!(log.len(), 100);
    assert_eq!((log[0].id.as_str(), log[0].by.as_str(), log[0].target.as_str()), ("l104", "admin", "label 104"));
    assert_eq!(log[1].by, "system");
    assert!(log[0].created_at.ends_with('Z'));
    let json = serde_json::to_value(&log[0]).unwrap();
    for k in ["id", "action", "targetType", "target", "note", "by", "createdAt"] {
        assert!(json.get(k).is_some(), "{k}");
    }
}
