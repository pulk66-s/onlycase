//! # Feature: « Top créateurs »
//!
//! - **Three tabs**, each over 7 days, 30 days or since the launch: collections completed (`collected`), distinct members
//!   who starred a case (`liked`), distinct collectors for creators who joined less than 90 days ago (`new`).
//! - **Who counts**: never the creator's own account, the team (ADMIN), banned or erased members; at least 3 distinct
//!   fans to be ranked; ties in alphabetical order (name, then handle). Listed: active creators with a collection on sale.
//! - **Low data**: under 3 ranked, no podium and the others « à découvrir », alphabetical, without a rank.
//! - **Money never counts**: purchases and subscriptions change nothing, and the module never reads them (source scan).
//! - **Cache**: in memory (per database), computed lazily, again after 6 h (Paris); the job never computes right after a
//!   restart. `GET /api/top-creators`: signed-in members, `tab` and `period` checked.
//!
//! ## What is tested
//! `top_creators::{rank_creators, initials_of, last_refresh_at, paris_refresh_at, by_creator_name, compute_top_creators,
//! top_snapshot, refresh_top_creators_if_due, get_top_creators, parse_top_params}` (src/top_creators.rs) and the route:
//! every test of `src/lib/top-creators.test.ts` and `src/server/top-creators.test.ts`.
//!
//! ## How
//! Demo collections from `test-support`, renamed and dated in SQL; completions, favourites, inventory, purchases and
//! subscriptions written in SQL; the clock frozen with `p.clock.set`.

mod common;

use std::collections::HashMap;
use std::sync::Arc;

use axum::http::StatusCode;
use catalog::top_creators::*;
use chrono::{NaiveDate, NaiveDateTime};
use common::*;
use serde_json::json;
use test_support::{create_demo_series, create_user, DemoSeries, NewUser};

fn at(s: &str) -> NaiveDateTime {
    chrono::DateTime::parse_from_rfc3339(s).unwrap().naive_utc()
}

/* ---------- the rules ---------- */

fn cand(id: &str, name: &str, days_ago: i64, series: i32, now: NaiveDateTime) -> TopCandidate {
    TopCandidate { id: id.into(), handle: id.into(), display_name: name.into(), created_at: now - chrono::Duration::days(days_ago), series_count: series }
}

fn sc(entries: &[(&str, i64, i64)]) -> HashMap<String, TopScore> {
    entries.iter().map(|(id, v, f)| (id.to_string(), TopScore { value: *v, fans: *f })).collect()
}

fn handles<T>(rows: &[T], h: impl Fn(&T) -> &str) -> Vec<String> {
    rows.iter().map(|r| h(r).to_string()).collect()
}

/// Port of "ranks by value…", "needs 3 distinct fans…", "breaks ties alphabetically…", "« Nouveaux talents »…", "with fewer
/// than 3 ranked…".
#[test]
fn ranking_rules() {
    let now = at("2026-11-27T12:00:00Z");
    let list = [cand("a", "Anouk", 200, 1, now), cand("b", "Bruno", 200, 1, now), cand("c", "Clara", 200, 1, now), cand("d", "Dora", 200, 1, now)];
    let r = rank_creators(TopTab::Collected, &list, &sc(&[("a", 5, 5), ("b", 12, 12), ("c", 8, 8), ("d", 3, 3)]), now);
    assert_eq!(r.ranked.iter().map(|x| (x.rank, x.handle.as_str(), x.value)).collect::<Vec<_>>(), [(1, "b", 12), (2, "c", 8), (3, "a", 5), (4, "d", 3)]);
    assert!(!r.low_data && r.discover.is_empty());

    let r = rank_creators(TopTab::Collected, &list, &sc(&[("a", 40, 2), ("b", 3, 3), ("c", 4, 3), ("d", 5, 3)]), now);
    assert_eq!(handles(&r.ranked, |x| &x.handle), ["d", "c", "b"]);

    let ties = [cand("zed", "Élodie", 200, 1, now), cand("abe", "Bruno", 200, 1, now), cand("emy", "elodie", 200, 1, now), cand("bob", "Bruno", 200, 1, now)];
    let r = rank_creators(TopTab::Liked, &ties, &sc(&[("zed", 4, 4), ("abe", 4, 4), ("emy", 4, 4), ("bob", 4, 4)]), now);
    assert_eq!(handles(&r.ranked, |x| &x.handle), ["abe", "bob", "emy", "zed"]);
    assert_eq!(by_creator_name(("Émile", "x"), ("Fanny", "a")), std::cmp::Ordering::Less);
    assert_eq!(by_creator_name(("[Bot] Zoé", "z"), ("Yann", "y")), std::cmp::Ordering::Greater);
    assert_eq!(by_creator_name(("[Bot] Anouk", "z"), ("Bruno", "a")), std::cmp::Ordering::Less);
    assert_eq!(by_creator_name(("😀", "a"), ("\u{FF21}", "a")), std::cmp::Ordering::Greater);

    let news = [cand("old", "Old", 90, 1, now), cand("new", "New", 89, 1, now), cand("fresh", "Fresh", 1, 1, now), cand("mid", "Mid", 30, 1, now)];
    let r = rank_creators(TopTab::New, &news, &sc(&[("old", 50, 50), ("new", 9, 9), ("fresh", 4, 4), ("mid", 3, 3)]), now);
    assert_eq!(handles(&r.ranked, |x| &x.handle), ["new", "fresh", "mid"]);
    assert_eq!(r.ranked[0].joined_days_ago, 89);
    assert!(is_new_creator(now - chrono::Duration::days(90) + chrono::Duration::milliseconds(1), now));
    assert!(!is_new_creator(now - chrono::Duration::days(90), now));

    let low = [cand("noah", "Noah Vidal", 200, 3, now), cand("maelle", "Maëlle Surf", 200, 1, now), cand("hugo", "Hugo Lens", 200, 2, now), cand("jules", "Jules Monti", 12, 1, now)];
    let r = rank_creators(TopTab::Collected, &low, &sc(&[("maelle", 9, 4), ("noah", 4, 3), ("hugo", 5, 2)]), now);
    assert!(r.low_data);
    assert_eq!(handles(&r.ranked, |x| &x.handle), ["maelle", "noah"]);
    assert_eq!(
        r.discover,
        [
            TopOther { handle: "hugo".into(), display_name: "Hugo Lens".into(), initials: "HL".into(), series_count: 2, is_new: false },
            TopOther { handle: "jules".into(), display_name: "Jules Monti".into(), initials: "JM".into(), series_count: 1, is_new: true },
        ]
    );
    assert_eq!(handles(&rank_creators(TopTab::New, &low, &HashMap::new(), now).discover, |x| &x.handle), ["jules"]);
}

/// Port of "initials: first letters of the first two words, without the [Bot] prefix; the handle otherwise".
#[test]
fn initials() {
    assert_eq!(initials_of("Maëlle Surf", "m"), "MS");
    assert_eq!(initials_of("Inès K.", "i"), "IK");
    assert_eq!(initials_of("[Bot] Gérard Mobilier", "g"), "GM");
    assert_eq!(initials_of("  élodie  ", "e"), "É");
    assert_eq!(initials_of("✨ ✨", "zoe_k"), "ZO");
}

/// Port of "is 6 h in Paris, winter (UTC+1) and summer (UTC+2) alike".
#[test]
fn the_daily_refresh_time_is_6_am_in_paris() {
    assert_eq!(last_refresh_at(at("2026-11-27T12:00:00Z")), at("2026-11-27T05:00:00Z"));
    assert_eq!(last_refresh_at(at("2026-07-14T12:00:00Z")), at("2026-07-14T04:00:00Z"));
    assert_eq!(last_refresh_at(at("2026-11-27T04:59:59Z")), at("2026-11-26T05:00:00Z"));
    assert_eq!(last_refresh_at(at("2026-11-27T05:00:00Z")), at("2026-11-27T05:00:00Z"));
    assert_eq!(paris_refresh_at(NaiveDate::from_ymd_opt(2026, 3, 29).unwrap()), at("2026-03-29T04:00:00Z"));
    assert_eq!(paris_refresh_at(NaiveDate::from_ymd_opt(2026, 10, 25).unwrap()), at("2026-10-25T05:00:00Z"));
}

/// Port of "neither imports nor queries payments, openings, subscriptions, invoices or amounts": the module's code
/// (comments removed) never names them, and it uses nothing but the database, time and serialisation.
#[test]
fn the_module_never_reads_spending_data() {
    let src = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/top_creators.rs")).unwrap();
    let code: String = src.lines().map(|l| l.split("//").next().unwrap_or("")).collect::<Vec<_>>().join("\n").to_lowercase();
    for word in ["purchase", "opening", "subscription", "invoice", "payment", "amount", "cents", "price", "shard", "spend", "budget", "referral", "streakreward", "economy", "crate::"] {
        assert!(!code.contains(word), "src/top_creators.rs mentions {word}");
    }
    // Every `use`, and no path into another crate of the workspace written inline (`economy::…`, `platform::…` outside these).
    let uses: Vec<&str> = src.lines().filter(|l| l.trim_start().starts_with("use ")).collect();
    let allowed = [
        "use std::collections::{HashMap, HashSet};",
        "use std::sync::{Arc, LazyLock, Mutex};",
        "use chrono::{NaiveDate, NaiveDateTime, TimeZone};",
        "use chrono_tz::Europe::Paris;",
        "use platform::time::iso;",
        "use platform::{Error, Platform, Result};",
        "use serde::Serialize;",
        "use unicode_normalization::char::is_combining_mark;",
        "use unicode_normalization::UnicodeNormalization;",
    ];
    for u in &uses {
        assert!(allowed.contains(&u.trim()), "{u}");
    }
    for krate in ["economy::", "mail::", "draw_engine::", "engagement::", "moderation::", "identity::"] {
        assert!(!code.contains(krate), "src/top_creators.rs reaches into {krate}");
    }
    assert_eq!(code.matches("platform::").count(), 2, "platform is used only for time::iso, Error, Platform and Result");
}

/* ---------- the database ---------- */

/// A creator with one collection on sale, renamed, who joined `days` days ago.
async fn creator(ctx: &Ctx, handle: &str, name: &str, days: i64) -> DemoSeries {
    let d = create_demo_series(&ctx.p.pool, &format!("-{handle}"), None).await;
    sqlx::query(r#"UPDATE "Creator" SET "handle" = $1, "displayName" = $2, "createdAt" = now() - make_interval(days => $3) WHERE "id" = $4"#)
        .bind(handle)
        .bind(name)
        .bind(days as i32)
        .bind(&d.creator_id)
        .execute(&ctx.p.pool)
        .await
        .unwrap();
    d
}

async fn members(ctx: &Ctx, n: usize) -> Vec<String> {
    let mut out = Vec::new();
    for _ in 0..n {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let (email, username) = (format!("{}@test.local", &id[..12]), format!("m{}", &id[..12]));
        out.push(create_user(&ctx.p.pool, NewUser { email: &email, username: &username, age_verified: true, ..Default::default() }).await);
    }
    out
}

async fn complete(ctx: &Ctx, user: &str, series: &str, days: i32) {
    sqlx::query(r#"INSERT INTO "SeriesCompletion" ("userId", "seriesId", "completedAt") VALUES ($1, $2, now() - make_interval(days => $3))"#)
        .bind(user)
        .bind(series)
        .bind(days)
        .execute(&ctx.p.pool)
        .await
        .unwrap();
}

async fn star(ctx: &Ctx, user: &str, case: &str, days: i32) {
    sqlx::query(r#"INSERT INTO "Favourite" ("userId", "caseId", "createdAt") VALUES ($1, $2, now() - make_interval(days => $3))"#)
        .bind(user)
        .bind(case)
        .bind(days)
        .execute(&ctx.p.pool)
        .await
        .unwrap();
}

async fn collect(ctx: &Ctx, user: &str, series: &str, days: i32) {
    sqlx::query(
        r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source", "firstObtainedAt")
           SELECT $1, "id", 1, 'DRAW', now() - make_interval(days => $3) FROM "Photo" WHERE "seriesId" = $2 AND NOT "isBonus" ORDER BY "number" LIMIT 1"#,
    )
    .bind(user)
    .bind(series)
    .bind(days)
    .execute(&ctx.p.pool)
    .await
    .unwrap();
}

async fn ranking(ctx: &Ctx, tab: TopTab, period: TopPeriod) -> TopRanking {
    ranking_of(&compute_top_creators(&ctx.p, ctx.p.now()).await.unwrap(), tab, period, None)
}

fn ranked(r: &TopRanking) -> Vec<(String, i64)> {
    r.ranked.iter().map(|x| (x.handle.clone(), x.value)).collect()
}

fn pairs(v: &[(&str, i64)]) -> Vec<(String, i64)> {
    v.iter().map(|(h, n)| (h.to_string(), *n)).collect()
}

/// Port of "« Les plus collectionnés » counts completions over 7 days, 30 days and since the launch".
#[tokio::test]
async fn collected_counts_completions_per_period() {
    let ctx = setup().await;
    let maelle = creator(&ctx, "maelle", "Maëlle Surf", 200).await;
    let ines = creator(&ctx, "ines", "Inès K.", 200).await;
    let hugo = creator(&ctx, "hugo", "Hugo Lens", 200).await;
    let fans = members(&ctx, 6).await;
    for f in &fans[..3] {
        complete(&ctx, f, &maelle.series_id, 2).await;
    }
    for f in &fans[..4] {
        complete(&ctx, f, &ines.series_id, 20).await;
    }
    for f in &fans {
        complete(&ctx, f, &hugo.series_id, 100).await;
    }
    assert_eq!(ranked(&ranking(&ctx, TopTab::Collected, TopPeriod::Days7).await), pairs(&[("maelle", 3)]));
    assert_eq!(ranked(&ranking(&ctx, TopTab::Collected, TopPeriod::Days30).await), pairs(&[("ines", 4), ("maelle", 3)]));
    let all = ranking(&ctx, TopTab::Collected, TopPeriod::All).await;
    assert_eq!(ranked(&all), pairs(&[("hugo", 6), ("ines", 4), ("maelle", 3)]));
    assert_eq!(all.ranked[0], TopRow { rank: 1, handle: "hugo".into(), display_name: "Hugo Lens".into(), initials: "HL".into(), value: 6, series_count: 1, joined_days_ago: 200 });
    assert!(!all.low_data);
}

/// Port of "« Coups de cœur » counts distinct members…" and "« Nouveaux talents » counts distinct collectors…".
#[tokio::test]
async fn liked_and_new_count_distinct_members() {
    let ctx = setup().await;
    let noah = creator(&ctx, "noah", "Noah Vidal", 200).await;
    exec(&ctx, &format!(r#"INSERT INTO "Case" ("id", "seriesId", "slug", "name", "priceCents", "bundlePriceCents", "drawConfig") SELECT 'second', "seriesId", 'noah-2', 'Deux', 1, 1, "drawConfig" FROM "Case" WHERE "id" = '{}'"#, noah.case_id)).await;
    let fans = members(&ctx, 5).await;
    for f in &fans[..4] {
        star(&ctx, f, &noah.case_id, 3).await;
    }
    star(&ctx, &fans[0], "second", 3).await;
    star(&ctx, &fans[4], &noah.case_id, 40).await;
    assert_eq!(ranked(&ranking(&ctx, TopTab::Liked, TopPeriod::Days7).await), pairs(&[("noah", 4)]));
    assert_eq!(ranked(&ranking(&ctx, TopTab::Liked, TopPeriod::All).await), pairs(&[("noah", 5)]));

    let yanis = creator(&ctx, "yanis", "Yanis Roche", 21).await;
    let leon = creator(&ctx, "leon", "Léon Bardet", 89).await;
    let old = creator(&ctx, "old", "Ancien", 91).await;
    for f in &fans {
        collect(&ctx, f, &yanis.series_id, 3).await;
        collect(&ctx, f, &old.series_id, 3).await;
    }
    for f in &fans[..3] {
        collect(&ctx, f, &leon.series_id, 10).await;
    }
    assert_eq!(ranked(&ranking(&ctx, TopTab::New, TopPeriod::Days7).await), pairs(&[("yanis", 5)]));
    let month = ranking(&ctx, TopTab::New, TopPeriod::Days30).await;
    assert_eq!(month.ranked.iter().map(|r| (r.handle.as_str(), r.value, r.joined_days_ago)).collect::<Vec<_>>(), [("yanis", 5, 21), ("leon", 3, 89)]);
    assert!(month.low_data && month.discover.is_empty());
}

/// Port of "ranks a creator only with 3 distinct fans".
#[tokio::test]
async fn three_distinct_fans_are_needed() {
    let ctx = setup().await;
    let a = creator(&ctx, "a", "Anouk", 200).await;
    let extra = create_demo_series(&ctx.p.pool, "-a2", None).await;
    exec(&ctx, &format!(r#"UPDATE "Series" SET "creatorId" = '{}' WHERE "id" = '{}'"#, a.creator_id, extra.series_id)).await;
    let fans = members(&ctx, 3).await;
    for f in &fans[..2] {
        complete(&ctx, f, &a.series_id, 1).await;
        complete(&ctx, f, &extra.series_id, 1).await;
    }
    assert!(ranking(&ctx, TopTab::Collected, TopPeriod::All).await.ranked.is_empty());
    complete(&ctx, &fans[2], &a.series_id, 1).await;
    assert_eq!(ranked(&ranking(&ctx, TopTab::Collected, TopPeriod::All).await), pairs(&[("a", 5)]));
}

/// Port of "never counts the creator's own account, the team (admins), banned or erased members".
#[tokio::test]
async fn own_account_team_banned_and_erased_never_count() {
    let ctx = setup().await;
    let a = creator(&ctx, "a", "Anouk", 10).await;
    let others = members(&ctx, 5).await;
    exec(&ctx, &format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, others[0])).await;
    exec(&ctx, &format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, others[1])).await;
    exec(&ctx, &format!(r#"UPDATE "User" SET "deletedAt" = now() WHERE "id" = '{}'"#, others[2])).await;
    let mut actors = vec![a.creator_user_id.clone()];
    actors.extend(others.iter().cloned());
    for u in &actors {
        complete(&ctx, u, &a.series_id, 1).await;
        star(&ctx, u, &a.case_id, 1).await;
        collect(&ctx, u, &a.series_id, 1).await;
    }
    for tab in TOP_TABS {
        assert!(ranking(&ctx, tab, TopPeriod::All).await.ranked.is_empty(), "{tab:?}");
    }
    let last = members(&ctx, 1).await;
    complete(&ctx, &last[0], &a.series_id, 1).await;
    assert_eq!(ranked(&ranking(&ctx, TopTab::Collected, TopPeriod::All).await), pairs(&[("a", 3)]));
}

/// Port of "lists only active creators with a collection on sale, like the Explorer" and "keeps the [Bot] demo creators
/// listed".
#[tokio::test]
async fn lists_creators_on_sale_only_bots_included() {
    let ctx = setup().await;
    let mut made = Vec::new();
    for h in ["a", "b", "c", "d"] {
        made.push(creator(&ctx, h, &h.to_uppercase(), 200).await);
    }
    let fans = members(&ctx, 3).await;
    for d in &made {
        for f in &fans {
            complete(&ctx, f, &d.series_id, 1).await;
        }
    }
    exec(&ctx, &format!(r#"UPDATE "Creator" SET "active" = false WHERE "id" = '{}'"#, made[1].creator_id)).await;
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'ARCHIVED' WHERE "id" = '{}'"#, made[2].series_id)).await;
    exec(&ctx, &format!(r#"UPDATE "Case" SET "active" = false WHERE "id" = '{}'"#, made[3].case_id)).await;
    assert_eq!(handles(&ranking(&ctx, TopTab::Collected, TopPeriod::All).await.ranked, |x| &x.handle), ["a"]);

    let bots = setup().await;
    create_demo_series(&bots.p.pool, "", None).await;
    let r = ranking(&bots, TopTab::Collected, TopPeriod::All).await;
    assert_eq!(r.discover, [TopOther { handle: "lunarivera".into(), display_name: "[Bot] Luna Rivera".into(), initials: "LR".into(), series_count: 1, is_new: true }]);
}

/// Port of "breaks ties alphabetically, by display name then handle".
#[tokio::test]
async fn ties_go_alphabetical() {
    let ctx = setup().await;
    let mut cases = Vec::new();
    for (h, n) in [("zz", "Clara"), ("bb", "Bruno"), ("aa", "Clara"), ("cc", "Élodie")] {
        cases.push(creator(&ctx, h, n, 200).await.case_id);
    }
    let fans = members(&ctx, 3).await;
    for c in &cases {
        for f in &fans {
            star(&ctx, f, c, 1).await;
        }
    }
    let r = ranking(&ctx, TopTab::Liked, TopPeriod::All).await;
    assert_eq!(r.ranked.iter().map(|x| (x.rank, x.handle.as_str())).collect::<Vec<_>>(), [(1, "bb"), (2, "aa"), (3, "zz"), (4, "cc")]);
}

/// Port of "low data: under 3 ranked, no podium and the others to discover in alphabetical order".
#[tokio::test]
async fn low_data_lists_the_others_to_discover() {
    let ctx = setup().await;
    let maelle = creator(&ctx, "maelle", "Maëlle Surf", 200).await;
    let noah = creator(&ctx, "noah", "Noah Vidal", 200).await;
    let hugo = creator(&ctx, "hugo", "Hugo Lens", 200).await;
    let ines = creator(&ctx, "ines", "Inès K.", 200).await;
    let fans = members(&ctx, 4).await;
    for f in &fans {
        complete(&ctx, f, &maelle.series_id, 2).await;
        complete(&ctx, f, &noah.series_id, 20).await;
        complete(&ctx, f, &hugo.series_id, 20).await;
    }
    for f in &fans[..3] {
        complete(&ctx, f, &ines.series_id, 3).await;
    }
    let week = ranking(&ctx, TopTab::Collected, TopPeriod::Days7).await;
    assert!(week.low_data);
    assert_eq!(handles(&week.ranked, |x| &x.handle), ["maelle", "ines"]);
    assert_eq!(handles(&week.discover, |x| &x.handle), ["hugo", "noah"]);
    let month = ranking(&ctx, TopTab::Collected, TopPeriod::Days30).await;
    assert!(!month.low_data && month.discover.is_empty());
}

/// Port of "purchases, subscriptions and their amounts change nothing in the ranking".
#[tokio::test]
async fn money_changes_nothing() {
    let ctx = setup().await;
    let rich = creator(&ctx, "rich", "Riche", 200).await;
    let poor = creator(&ctx, "poor", "Pauvre", 200).await;
    let fans = members(&ctx, 4).await;
    for f in &fans {
        complete(&ctx, f, &poor.series_id, 1).await;
    }
    for f in &fans[..3] {
        complete(&ctx, f, &rich.series_id, 1).await;
    }
    let now = ctx.p.now();
    let before = compute_top_creators(&ctx.p, now).await.unwrap();
    let rankings = |snap: &TopSnapshot| TOP_TABS.iter().flat_map(|&t| TOP_PERIODS.iter().map(move |&p| (t, p))).map(|(t, p)| ranking_of(snap, t, p, None)).collect::<Vec<_>>();
    exec(&ctx, &format!(r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval") VALUES ('vip', '{}', '{}', 'VIP', 99900, 30, 1)"#, rich.creator_id, rich.case_id)).await;
    for (i, f) in fans.iter().enumerate() {
        exec(&ctx, &format!(r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "status", "provider", "idempotencyKey") VALUES ('p{i}', '{f}', '{}', 10, 1000000, 'FULFILLED', 'mock', 'k{i}')"#, rich.case_id)).await;
        exec(&ctx, &format!(r#"INSERT INTO "Subscription" ("id", "userId", "planId", "status", "priceCents", "intervalDays", "casesPerInterval") VALUES ('s{i}', '{f}', 'vip', 'ACTIVE', 99900, 30, 1)"#)).await;
    }
    let after = compute_top_creators(&ctx.p, now).await.unwrap();
    assert_eq!(after, before);
    assert_eq!(rankings(&after), rankings(&before));
    assert_eq!(handles(&ranking_of(&after, TopTab::Collected, TopPeriod::All, None).ranked, |x| &x.handle), ["poor", "rich"]);
}

/* ---------- the cache ---------- */

/// Port of "is computed lazily on the first request, then served from memory until the next 6 h (Paris)" and
/// "concurrent first requests share one computation".
#[tokio::test]
async fn the_cache_is_lazy_and_daily() {
    let ctx = setup().await;
    ctx.p.clock.set(at("2026-11-27T10:00:00Z"));
    reset_top_creators_cache(&ctx.p).await;
    let a = creator(&ctx, "a", "Anouk", 200).await;
    let fans = members(&ctx, 3).await;
    let (x, y) = tokio::join!(top_snapshot(&ctx.p), top_snapshot(&ctx.p));
    let first = x.unwrap();
    assert!(Arc::ptr_eq(&first, &y.unwrap()));
    assert_eq!(first.computed_at, at("2026-11-27T10:00:00Z"));
    for f in &fans {
        complete(&ctx, f, &a.series_id, 0).await;
    }
    ctx.p.clock.set(at("2026-11-28T04:59:00Z"));
    assert!(Arc::ptr_eq(&top_snapshot(&ctx.p).await.unwrap(), &first));
    assert!(get_top_creators(&ctx.p, TopTab::Collected, TopPeriod::All).await.unwrap().ranked.is_empty());
    ctx.p.clock.set(at("2026-11-28T05:01:00Z"));
    let r = get_top_creators(&ctx.p, TopTab::Collected, TopPeriod::All).await.unwrap();
    assert_eq!(r.computed_at, at("2026-11-28T05:01:00Z"));
    assert_eq!(handles(&r.ranked, |x| &x.handle), ["a"]);
}

/// Port of "serves only creators still listed: one banned, closed or off sale since the computation leaves at once".
#[tokio::test]
async fn a_creator_no_longer_listed_leaves_at_once() {
    let ctx = setup().await;
    let mut made = Vec::new();
    for (h, n) in [("a", "Anouk"), ("b", "Bruno"), ("c", "Clara"), ("d", "Dora"), ("e", "Emma")] {
        made.push(creator(&ctx, h, n, 200).await);
    }
    let fans = members(&ctx, 3).await;
    for d in &made {
        for f in &fans {
            complete(&ctx, f, &d.series_id, 1).await;
        }
    }
    let ranks = |r: &TopAnswer| r.ranked.iter().map(|x| (x.rank, x.handle.clone())).collect::<Vec<_>>();
    let pairs = |v: &[(i64, &str)]| v.iter().map(|(r, h)| (*r, h.to_string())).collect::<Vec<_>>();
    let first = get_top_creators(&ctx.p, TopTab::Collected, TopPeriod::All).await.unwrap();
    assert_eq!(ranks(&first), pairs(&[(1, "a"), (2, "b"), (3, "c"), (4, "d"), (5, "e")]));
    exec(&ctx, &format!(r#"UPDATE "Creator" SET "active" = false WHERE "id" = '{}'"#, made[0].creator_id)).await;
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'SUSPENDED' WHERE "id" = '{}'"#, made[2].series_id)).await;
    let r = get_top_creators(&ctx.p, TopTab::Collected, TopPeriod::All).await.unwrap();
    assert_eq!(r.computed_at, first.computed_at);
    assert_eq!(ranks(&r), pairs(&[(1, "b"), (2, "d"), (3, "e")]));
    exec(&ctx, &format!(r#"UPDATE "Case" SET "active" = false WHERE "id" = '{}'"#, made[3].case_id)).await;
    let low = get_top_creators(&ctx.p, TopTab::Collected, TopPeriod::All).await.unwrap();
    assert_eq!(ranks(&low), pairs(&[(1, "b"), (2, "e")]));
    assert!(low.low_data);
}

/// Port of "the background task computes once 6 h has passed, never right after a restart".
#[tokio::test]
async fn the_job_computes_after_6_am_only() {
    let ctx = setup().await;
    ctx.p.clock.set(at("2026-11-27T10:00:00Z"));
    reset_top_creators_cache(&ctx.p).await;
    assert!(!refresh_top_creators_if_due(&ctx.p).await.unwrap());
    ctx.p.clock.set(at("2026-11-28T04:50:00Z"));
    assert!(!refresh_top_creators_if_due(&ctx.p).await.unwrap());
    ctx.p.clock.set(at("2026-11-28T05:10:00Z"));
    assert!(refresh_top_creators_if_due(&ctx.p).await.unwrap());
    let snap = top_snapshot(&ctx.p).await.unwrap();
    assert_eq!(snap.computed_at, at("2026-11-28T05:10:00Z"));
    ctx.p.clock.set(at("2026-11-28T05:20:00Z"));
    assert!(!refresh_top_creators_if_due(&ctx.p).await.unwrap());
    assert!(Arc::ptr_eq(&top_snapshot(&ctx.p).await.unwrap(), &snap));
}

/* ---------- the route ---------- */

/// Port of "needs a signed-in member" and "checks tab and period, with collected and 30 days by default".
#[tokio::test]
async fn the_route_needs_a_session_and_checks_its_parameters() {
    let ctx = setup().await;
    assert_eq!(get(&ctx, "/api/top-creators?tab=collected&period=7d", None).await.status, StatusCode::UNAUTHORIZED);
    let cookie = cookie_for(&ctx, &ctx.buyer).await;
    for q in ["?tab=money", "?period=1y", "?tab=collected&period=365d"] {
        let r = get(&ctx, &format!("/api/top-creators{q}"), Some(&cookie)).await;
        assert_eq!((r.status, r.code()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")), "{q}");
    }
    let r = get(&ctx, "/api/top-creators", Some(&cookie)).await;
    assert_eq!(r.status, StatusCode::OK);
    let v = r.json();
    assert_eq!(
        (v["tab"].clone(), v["period"].clone(), v["refreshHour"].clone(), v["minFans"].clone(), v["newCreatorDays"].clone(), v["lowData"].clone(), v["ranked"].clone(), v["discover"].clone()),
        (json!("collected"), json!("30d"), json!(6), json!(3), json!(90), json!(true), json!([]), json!([]))
    );
    assert!(v["computedAt"].is_string());
    let v = get(&ctx, "/api/top-creators?tab=new&period=all", Some(&cookie)).await.json();
    assert_eq!((v["tab"].clone(), v["period"].clone()), (json!("new"), json!("all")));
    assert_eq!(parse_top_params(Some("tab=&period=")).unwrap(), (TopTab::Collected, TopPeriod::Days30));
    assert_eq!(parse_top_params(Some("tab=liked&tab=money&period=7d")).unwrap(), (TopTab::Liked, TopPeriod::Days7));
}
