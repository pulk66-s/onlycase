//! # Feature: seeding the demo creators
//!
//! Development only. Each demo creator becomes a member (`<handle>@onlycase.local`, the given password, verified,
//! terms accepted, CREATOR) with a creator profile named "[Bot] …", their collections (pictures from Commons captioned
//! as cards, cover, rarities, photos numbered from 1, bonus 99, first three as previews, drops with their odds, rights
//! attested unless DRAFT) and their perks. Running it again only adds missing collections, photos, drops and perks, fixes the display
//! name, and redraws the pictures on request; a real member who took a demo handle is never touched.
//!
//! ## What is tested
//! `seed_creators` / `seed_demo_creators` (src/demo_creators.rs), `PicturePicker`, `commons_results`,
//! `commons_search_url`, and `create_demo_series` (src/demo.rs).
//!
//! ## How
//! A small creator spec (3 rarities, 6 photos, a bonus, 2 drops, plus a draft collection) seeded against the local fake Commons API
//! (`DEMO_COMMONS_API`); rows are read back in SQL. The full DEMO_CREATORS are checked without network in specs.rs.

mod common;

use common::{fake_media, setup, setup_with};
use demo::data::{CaseSpec, CreatorSpec, SeriesSpec};
use demo::demo::create_demo_series;
use demo::demo_creators::{case_slug, commons_results, commons_search_url, seed_creators, seed_demo_creators, sync_series, PicturePicker, SeedOptions};

fn spec(handle: &str) -> CreatorSpec {
    let photo = |t: &str, q: &str| (t.to_string(), q.to_string());
    CreatorSpec {
        handle: handle.into(),
        display_name: "Testeur Fou".into(),
        bio: "Bio.".into(),
        series: vec![
            SeriesSpec {
                slug: format!("{handle}-collection"),
                title: "Collection test".into(),
                description: "Desc.".into(),
                query: "cover thing".into(),
                tiers: vec!["Banal".into(), "Rare".into(), "Mythique".into()],
                photos: vec![
                    vec![photo("Un", "one"), photo("Deux", "two"), photo("Trois", "nothing here"), photo("Quatre", "four")],
                    vec![photo("Cinq", "five")],
                    vec![photo("Six", "six")],
                ],
                extra: None,
                bonus: Some(photo("Bonus", "bonus")),
                steep: None,
                status: None,
                cases: vec![CaseSpec::named("Standard", 199), CaseSpec { bundle: Some(1500), no_pity: Some(true), ..CaseSpec::named("Sans filet", 199) }],
            },
            SeriesSpec {
                slug: format!("{handle}-draft"),
                title: "Brouillon".into(),
                description: "Desc.".into(),
                query: "draft".into(),
                tiers: vec!["A".into(), "B".into(), "C".into()],
                photos: vec![vec![photo("a1", "a1"), photo("a2", "a2"), photo("a3", "a3")], vec![photo("b1", "b1")], vec![photo("c1", "c1")]],
                extra: None,
                bonus: None,
                steep: None,
                status: Some("DRAFT".into()),
                cases: vec![CaseSpec::named("Standard", 199)],
            },
        ],
    }
}

/// The search URL keeps the parameter order and encoding of `URLSearchParams`.
#[test]
fn the_commons_search_url_is_built_like_url_search_params() {
    let p = platform::Settings::development();
    let _ = p;
    let url = commons_search_url_for("chaise d'école");
    assert_eq!(
        url,
        "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=12&prop=imageinfo&iiprop=url%7Cmime&iiurlwidth=960&gsrsearch=chaise+d%27%C3%A9cole+filetype%3Abitmap"
    );
}

fn commons_search_url_for(q: &str) -> String {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let ctx = setup().await;
        commons_search_url(&ctx.p, q)
    })
}

/// Results come best match first (by `index`), only JPEG/PNG/WebP thumbnails, without their query string; anything
/// else (no results, not JSON) is an empty list.
#[test]
fn commons_results_keep_bitmaps_in_rank_order() {
    let body = br#"{"query":{"pages":{"12":{"index":2,"imageinfo":[{"mime":"image/jpeg","thumburl":"https://t/b.jpg?x=1"}]},
        "7":{"index":1,"imageinfo":[{"mime":"image/png","thumburl":"https://t/a.png"}]},
        "9":{"index":3,"imageinfo":[{"mime":"image/svg+xml","thumburl":"https://t/c.svg"}]},
        "3":{"index":4}}}}"#;
    assert_eq!(commons_results(body), vec!["https://t/a.png", "https://t/b.jpg"]);
    assert!(commons_results(b"{}").is_empty());
    assert!(commons_results(b"<html>").is_empty());
}

/// The picker never uses the same file twice, falls back on the collection query, and gives nothing when both find nothing.
#[tokio::test]
async fn the_picture_picker_never_reuses_a_file() {
    let (_, base) = fake_media().await;
    let ctx = setup_with(&[("DEMO_COMMONS_API", &format!("{base}/api.php"))]).await;
    let mut picker = PicturePicker::new("fallback");
    let a = picker.pick(&ctx.p, "one").await.unwrap();
    let b = picker.pick(&ctx.p, "one").await.unwrap();
    let c = picker.pick(&ctx.p, "one").await.unwrap(); // both "one" results used: the fallback's first
    assert!(!a.is_empty() && !b.is_empty() && !c.is_empty());
    let mut empty = PicturePicker::new("nothing either");
    assert!(empty.pick(&ctx.p, "nothing").await.is_none());
}

/// A new demo creator: a verified CREATOR account with the password, "[Bot] " profile, both collections (the draft
/// without rights attestation), photos numbered 1..6 + bonus 99 with previews 1-3, drops with slugs and bundle prices,
/// and stored pictures; the handle is reported as touched.
#[tokio::test]
async fn seeds_a_new_demo_creator_with_collections_pictures_and_drops() {
    let (_, base) = fake_media().await;
    let ctx = setup_with(&[("DEMO_COMMONS_API", &format!("{base}/api.php"))]).await;
    let logs = std::sync::Mutex::new(Vec::new());
    let log = |m: &str| logs.lock().unwrap().push(m.to_string());
    let touched = seed_creators(&ctx.p, &[spec("testeur")], "onlycase-dev", SeedOptions { refresh_art: false, log: Some(&log) }).await.unwrap();
    assert_eq!(touched, vec!["testeur"]);
    assert_eq!(*logs.lock().unwrap(), vec!["testeur / Collection test…", "testeur / Brouillon…"]);

    let (role, verified, terms, hash): (String, bool, Option<String>, Option<String>) = sqlx::query_as(
        r#"SELECT "role"::text, "emailVerifiedAt" IS NOT NULL, "termsVersion", "passwordHash" FROM "User" WHERE "email" = 'testeur@onlycase.local'"#,
    )
    .fetch_one(ctx.pool())
    .await
    .unwrap();
    assert_eq!((role.as_str(), verified, terms.as_deref()), ("CREATOR", true, Some(economy::company::terms_version_for("en"))));
    assert!(platform::password::verify_password("onlycase-dev", hash.as_deref()).await);
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "Creator" WHERE "displayName" = '[Bot] Testeur Fou' AND "kycVerifiedAt" IS NOT NULL"#).await, 1);

    let series: Vec<(String, String, bool, bool)> =
        sqlx::query_as(r#"SELECT "slug", "status"::text, "rightsAttestedAt" IS NOT NULL, "coverKey" IS NOT NULL FROM "Series" ORDER BY "slug""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(series, vec![("testeur-collection".into(), "LIVE".into(), true, true), ("testeur-draft".into(), "DRAFT".into(), false, true)]);
    let photos: Vec<(i32, String, bool, bool)> = sqlx::query_as(
        r#"SELECT p."number", p."rarity", p."isPreview", p."isBonus" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE s."slug" = 'testeur-collection' ORDER BY p."number""#,
    )
    .fetch_all(ctx.pool())
    .await
    .unwrap();
    let numbers: Vec<i32> = photos.iter().map(|p| p.0).collect();
    assert_eq!(numbers, vec![1, 2, 3, 4, 5, 6, 99]);
    assert_eq!(photos.iter().filter(|p| p.2).count(), 3);
    assert_eq!((photos[0].1.as_str(), photos[4].1.as_str(), photos[5].1.as_str()), ("BANAL", "RARE", "MYTHIQUE"));
    assert_eq!((photos[6].1.as_str(), photos[6].3), ("MYTHIQUE", true));
    let cases: Vec<(String, String, i32, i32)> =
        sqlx::query_as(r#"SELECT "slug", "name", "priceCents", "bundlePriceCents" FROM "Case" ORDER BY "slug""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(
        cases,
        vec![
            (case_slug("testeur-collection", "Sans filet"), "Collection test — Sans filet".into(), 199, 1500),
            (case_slug("testeur-collection", "Standard"), "Collection test — Standard".into(), 199, 1791),
            (case_slug("testeur-draft", "Standard"), "Brouillon — Standard".into(), 199, 1791),
        ]
    );
    let stored = std::fs::read_dir(ctx.storage.path().join("photos")).map(|d| d.count()).unwrap_or(0);
    assert!(stored >= 12, "{stored} photos stored");
}

/// Running it again adds only a missing collection, fixes a changed display name, keeps the pictures unless
/// `refresh_art`, which redraws them in place (same rows, new keys, old files deleted).
#[tokio::test]
async fn reruns_add_what_is_missing_and_redraw_on_request() {
    let (_, base) = fake_media().await;
    let ctx = setup_with(&[("DEMO_COMMONS_API", &format!("{base}/api.php"))]).await;
    let s = spec("testeur");
    seed_creators(&ctx.p, std::slice::from_ref(&s), "pw-onlycase", SeedOptions::default()).await.unwrap();
    assert!(seed_creators(&ctx.p, std::slice::from_ref(&s), "pw-onlycase", SeedOptions::default()).await.unwrap().is_empty());

    ctx.exec(r#"DELETE FROM "Case" WHERE "seriesId" IN (SELECT "id" FROM "Series" WHERE "slug" = 'testeur-draft')"#).await;
    ctx.exec(r#"DELETE FROM "Photo" WHERE "seriesId" IN (SELECT "id" FROM "Series" WHERE "slug" = 'testeur-draft')"#).await;
    ctx.exec(r#"DELETE FROM "Series" WHERE "slug" = 'testeur-draft'"#).await;
    ctx.exec(r#"UPDATE "Creator" SET "displayName" = 'Renamed'"#).await;
    assert_eq!(seed_creators(&ctx.p, std::slice::from_ref(&s), "pw-onlycase", SeedOptions::default()).await.unwrap(), vec!["testeur"]);
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "Series""#).await, 2);
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "Creator" WHERE "displayName" = '[Bot] Testeur Fou'"#).await, 1);

    let before: Vec<(String, String)> = sqlx::query_as(r#"SELECT "id", "storageKey" FROM "Photo" ORDER BY "id""#).fetch_all(ctx.pool()).await.unwrap();
    let touched = seed_creators(&ctx.p, std::slice::from_ref(&s), "pw-onlycase", SeedOptions { refresh_art: true, log: None }).await.unwrap();
    assert_eq!(touched, vec!["testeur"]);
    let after: Vec<(String, String)> = sqlx::query_as(r#"SELECT "id", "storageKey" FROM "Photo" ORDER BY "id""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(before.len(), after.len());
    for (b, a) in before.iter().zip(&after) {
        assert_eq!(b.0, a.0);
        assert_ne!(b.1, a.1);
        assert!(!ctx.storage.path().join(&b.1).exists(), "old file {} kept", b.1);
    }
}

/// Content added to a collection already seeded (`extra` photos, a new drop) reaches it on the next run: the missing
/// photos are numbered after the first ones and enter the draw now, the new drop is created, nothing else moves, and a
/// further run adds nothing.
#[tokio::test]
async fn reruns_add_the_extra_photos_and_drops_of_a_seeded_collection() {
    let (_, base) = fake_media().await;
    let ctx = setup_with(&[("DEMO_COMMONS_API", &format!("{base}/api.php"))]).await;
    let first = spec("testeur");
    seed_creators(&ctx.p, std::slice::from_ref(&first), "pw", SeedOptions::default()).await.unwrap();
    let before: Vec<(String, i32, String)> =
        sqlx::query_as(r#"SELECT p."id", p."number", p."storageKey" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE s."slug" = 'testeur-collection' ORDER BY p."number""#)
            .fetch_all(ctx.pool())
            .await
            .unwrap();

    let mut more = first.clone();
    let photo = |t: &str, q: &str| (t.to_string(), q.to_string());
    more.series[0].extra = Some(vec![vec![photo("Sept", "seven")], vec![], vec![photo("Huit", "eight")]]);
    more.series[0].cases.push(CaseSpec::named("Nouvelle", 249));
    let logs = std::sync::Mutex::new(Vec::new());
    let log = |m: &str| logs.lock().unwrap().push(m.to_string());
    assert_eq!(seed_creators(&ctx.p, std::slice::from_ref(&more), "pw", SeedOptions { refresh_art: false, log: Some(&log) }).await.unwrap(), vec!["testeur"]);
    assert_eq!(*logs.lock().unwrap(), vec!["testeur / Collection test: 3 added"]);

    let after: Vec<(String, i32, String, String, bool, Option<chrono::DateTime<chrono::Utc>>)> = sqlx::query_as(
        r#"SELECT p."id", p."number", p."title", p."rarity", p."isBonus", p."pendingAt" FROM "Photo" p JOIN "Series" s ON s."id" = p."seriesId" WHERE s."slug" = 'testeur-collection' ORDER BY p."number""#,
    )
    .fetch_all(ctx.pool())
    .await
    .unwrap();
    assert_eq!(after.len(), before.len() + 2);
    let kept: Vec<(&String, i32)> = after.iter().filter(|r| r.1 != 7 && r.1 != 8).map(|r| (&r.0, r.1)).collect();
    assert_eq!(kept, before.iter().map(|b| (&b.0, b.1)).collect::<Vec<_>>());
    let added: Vec<(i32, &str, &str)> = after.iter().filter(|r| r.1 == 7 || r.1 == 8).map(|r| (r.1, r.2.as_str(), r.3.as_str())).collect();
    assert_eq!(added, vec![(7, "Sept", "BANAL"), (8, "Huit", "MYTHIQUE")]);
    assert!(after.iter().all(|r| r.5.is_none()));
    assert_eq!(ctx.count(&format!(r#"SELECT count(*) FROM "Case" WHERE "slug" = '{}'"#, case_slug("testeur-collection", "Nouvelle"))).await, 1);

    let creator: String = sqlx::query_scalar(r#"SELECT "id" FROM "Creator" WHERE "handle" = 'testeur'"#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(sync_series(&ctx.p, &creator, "testeur", &more.series[0]).await.unwrap(), 0);
    assert_eq!(sync_series(&ctx.p, "someone-else", "testeur", &more.series[0]).await.unwrap(), 0);
    assert!(seed_creators(&ctx.p, std::slice::from_ref(&more), "pw", SeedOptions::default()).await.unwrap().is_empty());
}

/// A real member who took a demo handle (another email) is skipped and logged.
#[tokio::test]
async fn a_real_member_with_a_demo_handle_is_left_alone() {
    let ctx = setup().await;
    let user = test_support::create_user(ctx.pool(), test_support::NewUser { email: "real@example.com", username: "testeur", ..Default::default() }).await;
    ctx.exec(&format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('c', '{user}', 'testeur', 'Real')"#)).await;
    let logs = std::sync::Mutex::new(Vec::new());
    let log = |m: &str| logs.lock().unwrap().push(m.to_string());
    assert!(seed_creators(&ctx.p, &[spec("testeur")], "pw", SeedOptions { refresh_art: true, log: Some(&log) }).await.unwrap().is_empty());
    assert_eq!(*logs.lock().unwrap(), vec!["testeur: taken by a real member, skipped"]);
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "Series""#).await, 0);
}

/// Demo creators are reserved for development.
#[tokio::test]
async fn seeding_demo_creators_is_refused_in_production() {
    let ctx = setup_with(&[("NODE_ENV", "production")]).await;
    let err = seed_demo_creators(&ctx.p, "pw", SeedOptions::default()).await.unwrap_err();
    assert_eq!(err.to_string(), "Demo creators are reserved for development.");
}

/// `createDemoSeries`: Luna Rivera's live Golden Hour collection (18 photos, the first 3 as previews, bonus 99) and its
/// 2.99 € / 26.90 € drop, with a suffix for several copies.
#[tokio::test]
async fn create_demo_series_builds_golden_hour() {
    let ctx = setup().await;
    let d = create_demo_series(&ctx.p, "", None).await.unwrap();
    create_demo_series(&ctx.p, "-2", None).await.unwrap();
    assert_eq!(ctx.count(r#"SELECT count(*) FROM "Series" WHERE "status" = 'LIVE'"#).await, 2);
    let (handle, name): (String, String) = sqlx::query_as(r#"SELECT "handle", "displayName" FROM "Creator" WHERE "id" = $1"#).bind(&d.creator_id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((handle.as_str(), name.as_str()), ("lunarivera", "[Bot] Luna Rivera"));
    let photos: Vec<(i32, String, bool, bool)> = sqlx::query_as(r#"SELECT "number", "rarity", "isPreview", "isBonus" FROM "Photo" WHERE "seriesId" = $1 ORDER BY "number""#)
        .bind(&d.series_id)
        .fetch_all(ctx.pool())
        .await
        .unwrap();
    assert_eq!(photos.len(), 19);
    assert_eq!(photos.iter().filter(|p| p.2).count(), 3);
    assert_eq!((photos[17].1.as_str(), photos[18].0, photos[18].3), ("LEGENDARY", 99, true));
    let (slug, price, bundle): (String, i32, i32) = sqlx::query_as(r#"SELECT "slug", "priceCents", "bundlePriceCents" FROM "Case" WHERE "id" = $1"#).bind(&d.case_id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((slug.as_str(), price, bundle), ("golden-hour", 299, 2690));
}
