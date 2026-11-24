//! # Feature: the Explorer search and the favourites
//!
//! - **Search**: cases on sale only (active case, LIVE collection, active creator), newest first by default; without a
//!   text and without a type, only cases. The text ignores case and accents: a case by its name, its series' title or its
//!   creator; a series by its title or creator; a creator by name or handle.
//! - **Filters** (all on cases; a series or a creator shows when one of its cases passes): type, price of a case (min and
//!   max included), « Nouveautés » (30 days), the member's collection (started, not started, complete), active
//!   subscriptions, « craftable » (the series' shard balance covers the case's craft cost, never one's own case).
//! - **Sorts**: relevance (case name, then series title, then creator), newest, price up and down, name; ties: newest,
//!   then slug. Capped results with their totals.
//! - **Favourites**: idempotent star (first date kept), un-star, unknown or draft case refused; a favourite no longer on
//!   sale stays listed (`onSale: false`), recently added first; nobody sees another member's favourites.
//!
//! ## What is tested
//! `search::{search_catalog, parse_search_params, add_favourite, remove_favourite, list_favourites}` (src/search.rs):
//! every test of `search.test.ts` and `favourites.test.ts` (except the account deletion and export, tested in identity).
//!
//! ## How
//! Three demo collections from `test-support`, renamed and dated in SQL; ownership, completions, balances and
//! subscriptions written in SQL.

mod common;

use catalog::search::{add_favourite, list_favourites, parse_search_params, remove_favourite, search_catalog, CollectionFilter, SearchFilters, SearchType, Sort, LIMIT_CREATORS};
use common::*;
use platform::ErrorCode;
use test_support::{create_demo_series, DemoSeries};

struct Cat {
    golden: DemoSeries,
    tokyo: DemoSeries,
    backstage: DemoSeries,
}

/// golden-hour (2,99 €, 60 days ago, « [Bot] Luna Rivera »), tokyo « Tokyo by Night » (3,49 €, 10 days, « Inès K. »),
/// backstage « Backstage Été » (4,99 €, 2 days, « Noah Vidal »).
async fn catalogue(ctx: &Ctx) -> Cat {
    let golden = create_demo_series(&ctx.p.pool, "", None).await;
    let tokyo = create_demo_series(&ctx.p.pool, "-t", None).await;
    let backstage = create_demo_series(&ctx.p.pool, "-b", None).await;
    exec(ctx, &format!(r#"UPDATE "Case" SET "createdAt" = now() - interval '60 days' WHERE "id" = '{}'"#, golden.case_id)).await;
    exec(ctx, &format!(r#"UPDATE "Series" SET "createdAt" = now() - interval '60 days' WHERE "id" = '{}'"#, golden.series_id)).await;
    for (d, slug, title, name, handle, display, price, days) in [
        (&tokyo, "tokyo", "Tokyo by Night", "Case Tokyo", "ines", "Inès K.", 349, 10),
        (&backstage, "backstage", "Backstage Été", "Case Backstage", "noah", "Noah Vidal", 499, 2),
    ] {
        exec(ctx, &format!(r#"UPDATE "Creator" SET "handle" = '{handle}', "displayName" = '{display}' WHERE "id" = '{}'"#, d.creator_id)).await;
        exec(ctx, &format!(r#"UPDATE "Series" SET "slug" = '{slug}', "title" = '{title}', "createdAt" = now() - interval '{days} days' WHERE "id" = '{}'"#, d.series_id)).await;
        exec(ctx, &format!(r#"UPDATE "Case" SET "slug" = '{slug}', "name" = '{name}', "priceCents" = {price}, "createdAt" = now() - interval '{days} days' WHERE "id" = '{}'"#, d.case_id)).await;
    }
    Cat { golden, tokyo, backstage }
}

fn filters() -> SearchFilters {
    SearchFilters::default()
}

async fn slugs(ctx: &Ctx, f: SearchFilters) -> Vec<String> {
    search_catalog(&ctx.p, &ctx.buyer, &f).await.unwrap().cases.into_iter().map(|c| c.slug).collect()
}

async fn pause() {
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
}

/* ---------- search ---------- */

/// Port of "lists cases on sale only, newest first; only cases without a text or a type".
#[tokio::test]
async fn lists_cases_on_sale_only_newest_first() {
    let ctx = setup().await;
    let cat = catalogue(&ctx).await;
    let draft = create_demo_series(&ctx.p.pool, "-d", None).await;
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'IN_REVIEW' WHERE "id" = '{}'"#, draft.series_id)).await;
    let r = search_catalog(&ctx.p, &ctx.buyer, &filters()).await.unwrap();
    assert_eq!(r.cases.iter().map(|c| c.slug.as_str()).collect::<Vec<_>>(), ["backstage", "tokyo", "golden-hour"]);
    assert!(r.creators.is_empty() && r.series.is_empty());
    assert_eq!((r.total.creators, r.total.series, r.total.cases), (0, 0, 3));
    assert!(r.cases[0].on_sale && !r.cases[0].favourite && r.cases[0].is_new);
    exec(&ctx, &format!(r#"UPDATE "Case" SET "active" = false WHERE "id" = '{}'"#, cat.tokyo.case_id)).await;
    assert_eq!(slugs(&ctx, filters()).await, ["backstage", "golden-hour"]);
    exec(&ctx, &format!(r#"UPDATE "Creator" SET "active" = false WHERE "id" = '{}'"#, cat.backstage.creator_id)).await;
    assert_eq!(slugs(&ctx, filters()).await, ["golden-hour"]);
}

/// Port of "searches titles of series and cases and creators, ignoring case and accents".
#[tokio::test]
async fn searches_titles_and_creators_ignoring_case_and_accents() {
    let ctx = setup().await;
    catalogue(&ctx).await;
    let r = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { q: "ete".into(), ..filters() }).await.unwrap();
    assert_eq!(r.series.iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(), ["backstage"]);
    assert_eq!(r.cases.iter().map(|c| c.slug.as_str()).collect::<Vec<_>>(), ["backstage"]);
    assert!(r.creators.is_empty());
    assert_eq!(slugs(&ctx, SearchFilters { q: "case tok".into(), ..filters() }).await, ["tokyo"]);
    let ines = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { q: "INES".into(), ..filters() }).await.unwrap();
    assert_eq!(serde_json::to_value(&ines.creators).unwrap(), serde_json::json!([{ "handle": "ines", "displayName": "Inès K.", "verified": true, "seriesCount": 1 }]));
    assert_eq!((ines.series[0].slug.as_str(), ines.series[0].case_slug.as_str(), ines.series[0].from_price_cents, ines.series[0].case_count), ("tokyo", "tokyo", 349, 1));
    assert_eq!(ines.cases.iter().map(|c| c.slug.as_str()).collect::<Vec<_>>(), ["tokyo"]);
    let noah = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { q: "@noah".into(), ..filters() }).await.unwrap();
    assert_eq!(noah.creators.iter().map(|c| c.handle.as_str()).collect::<Vec<_>>(), ["noah"]);
    let none = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { q: "polaroid".into(), ..filters() }).await.unwrap();
    assert!(none.creators.is_empty() && none.series.is_empty() && none.cases.is_empty());
}

/// Port of "filters by type".
#[tokio::test]
async fn filters_by_type() {
    let ctx = setup().await;
    catalogue(&ctx).await;
    let r = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { kind: SearchType::Creators, ..filters() }).await.unwrap();
    // By name (« [Bot] Luna Rivera » sorts before letters).
    assert_eq!(r.creators.iter().map(|c| c.handle.as_str()).collect::<Vec<_>>(), ["lunarivera", "ines", "noah"]);
    assert!(r.series.is_empty() && r.cases.is_empty());
    let r = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { kind: SearchType::Series, ..filters() }).await.unwrap();
    assert_eq!(r.series.iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(), ["backstage", "tokyo", "golden-hour"]);
    assert!(r.cases.is_empty());
    let r = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { kind: SearchType::Cases, q: "noah".into(), ..filters() }).await.unwrap();
    assert!(r.creators.is_empty());
}

/// Port of "filters by case price, min and max included, and lists creators and series having such a case".
#[tokio::test]
async fn filters_by_case_price() {
    let ctx = setup().await;
    catalogue(&ctx).await;
    assert_eq!(slugs(&ctx, SearchFilters { max_cents: Some(349), ..filters() }).await, ["tokyo", "golden-hour"]);
    assert_eq!(slugs(&ctx, SearchFilters { min_cents: Some(349), ..filters() }).await, ["backstage", "tokyo"]);
    assert_eq!(slugs(&ctx, SearchFilters { min_cents: Some(300), max_cents: Some(400), ..filters() }).await, ["tokyo"]);
    let r = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { kind: SearchType::Creators, max_cents: Some(300), ..filters() }).await.unwrap();
    assert_eq!(r.creators.iter().map(|c| c.handle.as_str()).collect::<Vec<_>>(), ["lunarivera"]);
}

/// Port of "« Nouveautés »: cases put on sale in the last 30 days".
#[tokio::test]
async fn new_drops_are_the_last_30_days() {
    let ctx = setup().await;
    catalogue(&ctx).await;
    assert_eq!(slugs(&ctx, SearchFilters { new: true, ..filters() }).await, ["backstage", "tokyo"]);
    let all = search_catalog(&ctx.p, &ctx.buyer, &filters()).await.unwrap();
    assert!(!all.cases.iter().find(|c| c.slug == "golden-hour").unwrap().is_new);
}

/// Port of "« Ma collection »: started, not started, complete".
#[tokio::test]
async fn filters_by_the_members_collection() {
    let ctx = setup().await;
    let cat = catalogue(&ctx).await;
    let b = &ctx.buyer;
    let first = &photos(&ctx, &cat.golden.series_id).await[0].0;
    exec(&ctx, &format!(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") VALUES ('{b}', '{first}', 2, 'DRAW')"#)).await;
    exec(&ctx, &format!(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") SELECT '{b}', "id", 1, 'DRAW' FROM "Photo" WHERE "seriesId" = '{}' AND "isBonus" = false"#, cat.tokyo.series_id)).await;
    exec(&ctx, &format!(r#"INSERT INTO "SeriesCompletion" ("userId", "seriesId") VALUES ('{b}', '{}')"#, cat.tokyo.series_id)).await;
    assert_eq!(slugs(&ctx, SearchFilters { collection: Some(CollectionFilter::Started), ..filters() }).await, ["golden-hour"]);
    assert_eq!(slugs(&ctx, SearchFilters { collection: Some(CollectionFilter::Complete), ..filters() }).await, ["tokyo"]);
    assert_eq!(slugs(&ctx, SearchFilters { collection: Some(CollectionFilter::NotStarted), ..filters() }).await, ["backstage"]);
    let all = search_catalog(&ctx.p, b, &filters()).await.unwrap();
    let golden = all.cases.iter().find(|c| c.slug == "golden-hour").unwrap();
    assert_eq!(serde_json::to_value(&golden.collection).unwrap(), serde_json::json!({ "owned": 1, "total": 18, "complete": false }));
    let other = new_user(&ctx.p, "o@test.local", "o").await;
    let r = search_catalog(&ctx.p, &other, &SearchFilters { collection: Some(CollectionFilter::NotStarted), ..filters() }).await.unwrap();
    assert_eq!(r.cases.len(), 3);
}

/// Port of "« Mes abonnements »: cases of creators the member has an active subscription with".
#[tokio::test]
async fn filters_by_active_subscriptions() {
    let ctx = setup().await;
    let cat = catalogue(&ctx).await;
    exec(&ctx, &format!(
        r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval") VALUES ('plan', '{}', '{}', 'Mensuel', 500, 30, 2)"#,
        cat.tokyo.creator_id, cat.tokyo.case_id
    ))
    .await;
    exec(&ctx, &format!(r#"INSERT INTO "Subscription" ("id", "userId", "planId", "status", "priceCents", "intervalDays", "casesPerInterval") VALUES ('sub', '{}', 'plan', 'INCOMPLETE', 500, 30, 2)"#, ctx.buyer)).await;
    let sub = || SearchFilters { subscribed: true, ..filters() };
    assert!(slugs(&ctx, sub()).await.is_empty());
    exec(&ctx, r#"UPDATE "Subscription" SET "status" = 'ACTIVE'"#).await;
    assert_eq!(slugs(&ctx, sub()).await, ["tokyo"]);
    exec(&ctx, r#"UPDATE "Subscription" SET "status" = 'ENDED'"#).await;
    assert!(slugs(&ctx, sub()).await.is_empty());
}

/// Port of "« Fabricable avec tes éclats »: the series' shard balance covers the case's craft cost, never one's own case".
#[tokio::test]
async fn filters_cases_craftable_with_the_members_shards() {
    let ctx = setup().await;
    let cat = catalogue(&ctx).await;
    let shards: serde_json::Value = sqlx::query_scalar(&format!(r#"SELECT "shardConfig" FROM "Series" WHERE "id" = '{}'"#, cat.golden.series_id)).fetch_one(&ctx.p.pool).await.unwrap();
    let cost = draw_engine::case_craft_cost(&draw_config(&ctx, &cat.golden.case_id).await, &draw_engine::ShardConfig::parse(&shards).unwrap());
    let b = &ctx.buyer;
    exec(&ctx, &format!(r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ('{b}', '{}', {}), ('{b}', '{}', 10000)"#, cat.golden.series_id, cost - 1, cat.backstage.series_id)).await;
    let craft = || SearchFilters { craftable: true, ..filters() };
    assert_eq!(slugs(&ctx, craft()).await, ["backstage"]);
    exec(&ctx, &format!(r#"UPDATE "ShardBalance" SET "balance" = {cost} WHERE "seriesId" = '{}'"#, cat.golden.series_id)).await;
    assert_eq!(slugs(&ctx, craft()).await, ["backstage", "golden-hour"]);
    let own = &cat.backstage.creator_user_id;
    exec(&ctx, &format!(r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ('{own}', '{}', 10000)"#, cat.backstage.series_id)).await;
    assert!(search_catalog(&ctx.p, own, &craft()).await.unwrap().cases.is_empty());
}

/// Port of "sorts by relevance, newest, price and name; ties fall back to the newest".
#[tokio::test]
async fn sorts_by_relevance_newest_price_and_name() {
    let ctx = setup().await;
    catalogue(&ctx).await;
    let by = |sort| SearchFilters { sort: Some(sort), ..filters() };
    assert_eq!(slugs(&ctx, by(Sort::Newest)).await, ["backstage", "tokyo", "golden-hour"]);
    assert_eq!(slugs(&ctx, by(Sort::PriceAsc)).await, ["golden-hour", "tokyo", "backstage"]);
    assert_eq!(slugs(&ctx, by(Sort::PriceDesc)).await, ["backstage", "tokyo", "golden-hour"]);
    assert_eq!(slugs(&ctx, by(Sort::Name)).await, ["backstage", "golden-hour", "tokyo"]);
    exec(&ctx, r#"UPDATE "Case" SET "name" = 'Night Owl' WHERE "slug" = 'golden-hour'"#).await;
    exec(&ctx, r#"UPDATE "Creator" SET "displayName" = 'Noah Night' WHERE "handle" = 'noah'"#).await;
    assert_eq!(slugs(&ctx, SearchFilters { q: "night".into(), ..filters() }).await, ["golden-hour", "tokyo", "backstage"]);
    let series = |sort| SearchFilters { kind: SearchType::Series, sort: Some(sort), ..filters() };
    let r = search_catalog(&ctx.p, &ctx.buyer, &series(Sort::PriceDesc)).await.unwrap();
    assert_eq!(r.series.iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(), ["backstage", "tokyo", "golden-hour"]);
    let r = search_catalog(&ctx.p, &ctx.buyer, &series(Sort::Name)).await.unwrap();
    assert_eq!(r.series.iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(), ["backstage", "golden-hour", "tokyo"]);
}

/// Port of "in the Favoris tab: only the member's favourites, off-sale ones included, filters applied, recently added first".
#[tokio::test]
async fn the_favourites_tab_lists_only_the_members_favourites() {
    let ctx = setup().await;
    let cat = catalogue(&ctx).await;
    add_favourite(&ctx.p, &ctx.buyer, "tokyo").await.unwrap();
    pause().await;
    add_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap();
    exec(&ctx, &format!(r#"UPDATE "Case" SET "active" = false WHERE "id" = '{}'"#, cat.tokyo.case_id)).await;
    let fav = || SearchFilters { favourites: true, ..filters() };
    let r = search_catalog(&ctx.p, &ctx.buyer, &fav()).await.unwrap();
    assert_eq!(r.sort, Sort::Recent);
    assert_eq!(r.cases.iter().map(|c| (c.slug.as_str(), c.on_sale, c.favourite)).collect::<Vec<_>>(), [("golden-hour", true, true), ("tokyo", false, true)]);
    assert!(r.creators.is_empty() && r.series.is_empty());
    assert_eq!(slugs(&ctx, SearchFilters { sort: Some(Sort::PriceDesc), ..fav() }).await, ["tokyo", "golden-hour"]);
    assert_eq!(slugs(&ctx, SearchFilters { q: "tokyo".into(), ..fav() }).await, ["tokyo"]);
    assert_eq!(slugs(&ctx, SearchFilters { max_cents: Some(300), ..fav() }).await, ["golden-hour"]);
    let all = search_catalog(&ctx.p, &ctx.buyer, &filters()).await.unwrap();
    assert!(all.cases.iter().find(|c| c.slug == "golden-hour").unwrap().favourite);
}

/// Port of "lists every starred slug, even beyond the cards it returns".
#[tokio::test]
async fn lists_every_starred_slug() {
    let ctx = setup().await;
    create_demo_series(&ctx.p.pool, "", None).await;
    create_demo_series(&ctx.p.pool, "-b", None).await;
    add_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap();
    pause().await;
    add_favourite(&ctx.p, &ctx.buyer, "golden-hour-b").await.unwrap();
    assert_eq!(list_favourites(&ctx.p, &ctx.buyer).await.unwrap().slugs, ["golden-hour-b", "golden-hour"]);
}

/// Port of "never shows a series waiting for review, by its title or by type".
#[tokio::test]
async fn never_shows_a_series_in_review() {
    let ctx = setup().await;
    let cat = catalogue(&ctx).await;
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'IN_REVIEW' WHERE "id" = '{}'"#, cat.tokyo.series_id)).await;
    let r = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { q: "tokyo".into(), ..filters() }).await.unwrap();
    assert!(r.series.is_empty() && r.cases.is_empty());
    let r = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { kind: SearchType::Series, ..filters() }).await.unwrap();
    assert_eq!(r.series.iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(), ["backstage", "golden-hour"]);
    let r = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { q: "ines".into(), kind: SearchType::Creators, ..filters() }).await.unwrap();
    assert!(r.creators.is_empty());
}

/// Port of "treats a case whose draw settings can't be read as not craftable, without failing the search".
#[tokio::test]
async fn an_unreadable_draw_config_is_not_craftable() {
    let ctx = setup().await;
    let cat = catalogue(&ctx).await;
    exec(&ctx, &format!(r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ('{}', '{}', 10000)"#, ctx.buyer, cat.golden.series_id)).await;
    exec(&ctx, &format!(r#"UPDATE "Case" SET "drawConfig" = '{{"broken": true}}' WHERE "id" = '{}'"#, cat.golden.case_id)).await;
    assert_eq!(slugs(&ctx, filters()).await, ["backstage", "tokyo", "golden-hour"]);
    assert!(slugs(&ctx, SearchFilters { craftable: true, ..filters() }).await.is_empty());
}

/// Port of "caps the results".
#[tokio::test]
async fn caps_the_results() {
    let ctx = setup().await;
    for i in 0..LIMIT_CREATORS + 2 {
        create_demo_series(&ctx.p.pool, &format!("-{i}"), None).await;
    }
    let r = search_catalog(&ctx.p, &ctx.buyer, &SearchFilters { kind: SearchType::Creators, ..filters() }).await.unwrap();
    assert_eq!((r.creators.len(), r.total.creators), (LIMIT_CREATORS, LIMIT_CREATORS + 2));
}

/// Port of "reads its query string, ignoring empty values and refusing unknown ones".
#[test]
fn reads_its_query_string() {
    let f = parse_search_params(Some("q=ete&type=series&minCents=100&maxCents=&new=1&collection=started&sort=name&craftable=true&q=ignored")).unwrap();
    assert_eq!(
        f,
        SearchFilters { q: "ete".into(), kind: SearchType::Series, min_cents: Some(100), max_cents: None, new: true, collection: Some(CollectionFilter::Started), subscribed: false, craftable: true, sort: Some(Sort::Name), favourites: false }
    );
    for bad in ["type=photos", "minCents=-1", "minCents=1.5", "maxCents=abc", "sort=trending", "new=yes"] {
        assert!(parse_search_params(Some(bad)).is_err(), "{bad}");
    }
    assert_eq!(parse_search_params(None).unwrap(), SearchFilters::default());
}

/* ---------- favourites ---------- */

/// Port of "adds and removes a case, and lists it with the search's card data".
#[tokio::test]
async fn adds_and_removes_a_favourite() {
    let ctx = setup().await;
    create_demo_series(&ctx.p.pool, "", None).await;
    let added = add_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap();
    assert_eq!((added.favourite, added.count), (true, 1));
    let list = list_favourites(&ctx.p, &ctx.buyer).await.unwrap();
    assert_eq!(list.count, 1);
    let v = serde_json::to_value(&list.cases[0]).unwrap();
    assert_eq!((v["slug"].clone(), v["priceCents"].clone(), v["bundlePriceCents"].clone(), v["onSale"].clone(), v["favourite"].clone()), (serde_json::json!("golden-hour"), serde_json::json!(299), serde_json::json!(2690), serde_json::json!(true), serde_json::json!(true)));
    assert_eq!(v["series"]["photoCount"], 18);
    assert_eq!(v["collection"], serde_json::json!({ "owned": 0, "total": 18, "complete": false }));
    assert!(v["favouritedAt"].as_str().unwrap().ends_with('Z'));
    let removed = remove_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap();
    assert_eq!((removed.favourite, removed.count), (false, 0));
    assert!(list_favourites(&ctx.p, &ctx.buyer).await.unwrap().cases.is_empty());
}

/// Port of "is idempotent: one row per member and case, the first date kept; removing twice is fine".
#[tokio::test]
async fn starring_is_idempotent() {
    let ctx = setup().await;
    let demo = create_demo_series(&ctx.p.pool, "", None).await;
    add_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap();
    let first: chrono::NaiveDateTime = sqlx::query_scalar(r#"SELECT "createdAt" FROM "Favourite""#).fetch_one(&ctx.p.pool).await.unwrap();
    pause().await;
    assert_eq!(add_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap().count, 1);
    let (a, b) = tokio::join!(add_favourite(&ctx.p, &ctx.buyer, "golden-hour"), add_favourite(&ctx.p, &ctx.buyer, "golden-hour"));
    a.unwrap();
    b.unwrap();
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "Favourite""#).await, 1);
    let after: chrono::NaiveDateTime = sqlx::query_scalar(r#"SELECT "createdAt" FROM "Favourite""#).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!(after, first);
    remove_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap();
    assert_eq!(remove_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap().count, 0);
    // The table itself refuses a second row for the same pair.
    let insert = format!(r#"INSERT INTO "Favourite" ("userId", "caseId") VALUES ('{}', '{}')"#, ctx.buyer, demo.case_id);
    exec(&ctx, &insert).await;
    assert!(sqlx::query(&insert).execute(&ctx.p.pool).await.is_err());
}

/// Port of "refuses to star an unknown case or a draft one; un-starring never tells them apart".
#[tokio::test]
async fn refuses_an_unknown_or_draft_case() {
    let ctx = setup().await;
    let demo = create_demo_series(&ctx.p.pool, "", None).await;
    assert_eq!(code(add_favourite(&ctx.p, &ctx.buyer, "nope").await), ErrorCode::NOT_FOUND);
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'DRAFT' WHERE "id" = '{}'"#, demo.series_id)).await;
    assert_eq!(code(add_favourite(&ctx.p, &ctx.buyer, "golden-hour").await), ErrorCode::NOT_FOUND);
    // Un-starring answers the same for an unknown, a draft or a not-starred case.
    for slug in ["nope", "golden-hour"] {
        let r = remove_favourite(&ctx.p, &ctx.buyer, slug).await.unwrap();
        assert_eq!((r.favourite, r.count), (false, 0));
    }
}

/// Port of "keeps a case no longer on sale in the list, flagged, and starred last first".
#[tokio::test]
async fn keeps_a_favourite_no_longer_on_sale_flagged() {
    let ctx = setup().await;
    let a = create_demo_series(&ctx.p.pool, "", None).await;
    let b = create_demo_series(&ctx.p.pool, "-b", None).await;
    let c = create_demo_series(&ctx.p.pool, "-c", None).await;
    for slug in ["golden-hour", "golden-hour-b", "golden-hour-c"] {
        add_favourite(&ctx.p, &ctx.buyer, slug).await.unwrap();
        pause().await;
    }
    exec(&ctx, &format!(r#"UPDATE "Case" SET "active" = false WHERE "id" = '{}'"#, a.case_id)).await;
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'ARCHIVED' WHERE "id" = '{}'"#, b.series_id)).await;
    exec(&ctx, &format!(r#"UPDATE "Creator" SET "active" = false WHERE "id" = '{}'"#, c.creator_id)).await;
    let list = list_favourites(&ctx.p, &ctx.buyer).await.unwrap();
    assert_eq!(
        list.cases.iter().map(|k| (k.slug.as_str(), k.on_sale)).collect::<Vec<_>>(),
        [("golden-hour-c", false), ("golden-hour-b", false), ("golden-hour", false)]
    );
    remove_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap();
    assert_eq!(add_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap().count, 3);
}

/// Port of "only shows a member their own favourites".
#[tokio::test]
async fn only_shows_a_member_their_own_favourites() {
    let ctx = setup().await;
    create_demo_series(&ctx.p.pool, "", None).await;
    let other = new_user(&ctx.p, "other@test.local", "other").await;
    add_favourite(&ctx.p, &other, "golden-hour").await.unwrap();
    let mine = list_favourites(&ctx.p, &ctx.buyer).await.unwrap();
    assert_eq!((mine.cases.len(), mine.count, mine.slugs.len()), (0, 0, 0));
    assert_eq!(list_favourites(&ctx.p, &other).await.unwrap().count, 1);
    remove_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap();
    assert_eq!(list_favourites(&ctx.p, &other).await.unwrap().count, 1);
}

/// Deleting a case removes its stars (cascade).
#[tokio::test]
async fn deleting_a_case_removes_its_stars() {
    let ctx = setup().await;
    let a = create_demo_series(&ctx.p.pool, "", None).await;
    create_demo_series(&ctx.p.pool, "-b", None).await;
    add_favourite(&ctx.p, &ctx.buyer, "golden-hour").await.unwrap();
    add_favourite(&ctx.p, &ctx.buyer, "golden-hour-b").await.unwrap();
    exec(&ctx, &format!(r#"DELETE FROM "Case" WHERE "id" = '{}'"#, a.case_id)).await;
    let list = list_favourites(&ctx.p, &ctx.buyer).await.unwrap();
    assert_eq!(list.cases.iter().map(|c| c.slug.as_str()).collect::<Vec<_>>(), ["golden-hour-b"]);
}
