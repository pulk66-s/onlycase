//! # Feature: the catalogue and its media over HTTP
//!
//! - `GET /api/creators?q=`, `GET /api/cases`, `GET /api/cases/recommended`, `GET /api/me/collections[?first=1]`:
//!   signed-in members only, JSON shapes `{ creators }`, `{ cases }`, `{ recommendations }`, `{ collections, first }`.
//! - `GET /api/search?…`, `GET /api/me/favourites`, `PUT|DELETE /api/me/favourites/{slug}`: signed-in members only;
//!   `{ creators, series, cases, total, sort }`, `{ cases, count }`, `{ favourite, count }`; a bad parameter is a 400
//!   `INVALID_BODY`; starring is rate limited (300 an hour) and refused from another site.
//! - `GET /api/photos/{id}/image[?size=thumb]`: only to the photo's owners and to the creator of its collection
//!   (moderators: any photo, hidden ones included); a hidden photo is served to nobody else; "doesn't exist" otherwise.
//!   Private cache headers; videos by byte ranges (206, one 1 MB chunk for an open range, 416 out of range); seeded demo
//!   photos without a file get a placeholder SVG, never cached. Moderators are `may_moderate` (with SUPER_ADMIN_EMAIL set,
//!   another ADMIN is not one). Flag `privateMedia` on: the URL must carry a signature for the signed-in member (403 when
//!   expired, tampered, made for another account or size, or missing after PRIVATE_MEDIA_GRACE_UNTIL), checked after the
//!   session and before the ownership (a non-holder keeps 404); the cache drops to the rest of the URL's validity (≤ 1 h).
//! - `GET /api/photos/{id}/url[?size=thumb]`: `{ url }`, a fresh URL of the photo for the signed-in member (signed while
//!   `privateMedia` is on), `no-store`; it gives no access by itself.
//! - `GET /api/photos/{id}/preview`: the teaser of a photo marked as preview, for any member while the collection is on
//!   sale, for its creator, and for moderators.
//! - `GET /api/series/{slug}/cover`: a draft's cover only for its creator; a suspended collection shows the placeholder
//!   except to its creator and moderators; no cover → placeholder SVG.
//!
//! ## What is tested
//! The catalogue and media handlers of `catalog::http` (src/http.rs).
//!
//! ## How
//! Requests through the router; photos stored in a temporary `STORAGE_DIR`; ownership, hiding and statuses set in SQL.

mod common;

use axum::http::StatusCode;
use catalog::creator::{create_case, CaseInput};
use common::*;
use platform::media_url::{media_key, signed_media_url, MediaSize, MediaUrls};
use serde_json::json;
use test_support::create_demo_series;

/// The catalogue routes answer 401 without a session.
#[tokio::test]
async fn catalogue_routes_need_a_session() {
    let ctx = setup().await;
    for uri in ["/api/creators", "/api/cases", "/api/cases/recommended", "/api/me/collections", "/api/photos/x/image", "/api/photos/x/preview", "/api/photos/x/url", "/api/series/x/cover", "/api/search", "/api/me/favourites"] {
        assert_eq!(get(&ctx, uri, None).await.status, StatusCode::UNAUTHORIZED, "{uri}");
    }
}

/// Search, marketplace, recommendations and "my collections" with `?first=1` (the collection of the most recent one).
#[tokio::test]
async fn search_marketplace_recommendations_and_my_collections() {
    let ctx = setup().await;
    create_demo_series(&ctx.p.pool, "", None).await;
    let cookie = cookie_for(&ctx, &ctx.buyer).await;
    let r = get(&ctx, "/api/creators?q=%40Rivera", Some(&cookie)).await;
    assert_eq!(r.json(), json!({ "creators": [{ "handle": "lunarivera", "displayName": "[Bot] Luna Rivera", "verified": true, "seriesCount": 1 }] }));
    assert_eq!(get(&ctx, "/api/creators", Some(&cookie)).await.json()["creators"].as_array().unwrap().len(), 1);
    let cases = get(&ctx, "/api/cases", Some(&cookie)).await.json();
    assert_eq!(cases["cases"][0]["slug"], "golden-hour");
    assert_eq!(cases["cases"][0]["tiers"][4], json!({ "label": "Legendary", "color": "#f5b301", "count": 1 }));
    let reco = get(&ctx, "/api/cases/recommended", Some(&cookie)).await.json();
    assert_eq!(reco["recommendations"][0]["slug"], "golden-hour");
    assert_eq!(reco["recommendations"][0]["reason"]["kind"], "new");

    assert_eq!(get(&ctx, "/api/me/collections?first=1", Some(&cookie)).await.json(), json!({ "collections": [], "first": null }));
    open(&ctx, 1, "golden-hour", &ctx.buyer).await.unwrap();
    let mine = get(&ctx, "/api/me/collections", Some(&cookie)).await.json();
    assert_eq!((mine["collections"][0]["slug"].clone(), mine["first"].clone()), (json!("golden-hour"), json!(null)));
    let first = get(&ctx, "/api/me/collections?first=1", Some(&cookie)).await.json();
    assert_eq!(first["first"]["series"]["slug"], "golden-hour");
    assert_eq!(first["first"]["owned"], 1);
}

async fn stored_photo(ctx: &Ctx) -> (String, String) {
    let s = make_series(ctx, &["COMMON"], false).await;
    photos(ctx, &s).await.into_iter().next().map(|(id, _, key)| (id, key)).unwrap()
}

async fn admin_cookie(ctx: &Ctx) -> String {
    let admin = new_user(&ctx.p, "admin@test.local", "admin").await;
    exec(ctx, &format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{admin}'"#)).await;
    cookie_for(ctx, &admin).await
}

/// The image goes to its creator and its owners only (others: 404), with private cache headers; thumbnails too.
#[tokio::test]
async fn photo_images_are_served_to_owners_and_the_creator_only() {
    let ctx = setup().await;
    let (photo, key) = stored_photo(&ctx).await;
    let uri = format!("/api/photos/{photo}/image");
    let creator = cookie_for(&ctx, &ctx.creator).await;
    let buyer = cookie_for(&ctx, &ctx.buyer).await;
    let r = get(&ctx, &uri, Some(&creator)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.bytes, std::fs::read(ctx.storage.path().join(&key)).unwrap());
    for (h, v) in [("content-type", "image/webp"), ("cache-control", "private, max-age=86400, immutable"), ("x-content-type-options", "nosniff"), ("vary", "Cookie"), ("accept-ranges", "bytes")] {
        assert_eq!(r.header(h), Some(v), "{h}");
    }
    assert_eq!(r.header("content-length"), Some(r.bytes.len().to_string().as_str()));
    assert_eq!(get(&ctx, &uri, Some(&buyer)).await.code(), json!("NOT_FOUND"));
    exec(&ctx, &format!(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") VALUES ('{}', '{photo}', 1, 'DRAW')"#, ctx.buyer)).await;
    assert_eq!(get(&ctx, &uri, Some(&buyer)).await.status, StatusCode::OK);
    let thumb = get(&ctx, &format!("{uri}?size=thumb"), Some(&buyer)).await;
    assert_eq!(thumb.bytes, std::fs::read(ctx.storage.path().join(key.replace(".webp", ".t.webp"))).unwrap());

    // Hidden by a moderator: nobody but moderators.
    exec(&ctx, &format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{photo}'"#)).await;
    assert_eq!(get(&ctx, &uri, Some(&buyer)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(get(&ctx, &uri, Some(&creator)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(get(&ctx, &uri, Some(&admin_cookie(&ctx).await)).await.status, StatusCode::OK);
    assert_eq!(get(&ctx, "/api/photos/unknown/image", Some(&creator)).await.status, StatusCode::NOT_FOUND);
}

/// Videos by byte ranges: exact range, open range (one 1 MB chunk), suffix range, out of range (416), no range.
#[tokio::test]
async fn videos_are_served_by_byte_ranges() {
    let ctx = setup().await;
    let (s, _) = catalog::creator::create_series(&ctx.p, &ctx.creator, "Videos", None).await.unwrap();
    // A real clean video (uploads are parsed and cleaned) padded past 1 MB with a zeroed top-level `free` box.
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures/video/faststart.mov");
    let mut video = catalog::video_metadata::strip_video_metadata(&std::fs::read(fixture).unwrap()).unwrap().output;
    let pad = 1024 * 1024 + 500;
    video.extend_from_slice(&((pad + 8) as u32).to_be_bytes());
    video.extend_from_slice(b"free");
    video.extend(std::iter::repeat_n(0, pad));
    let (photo, _) = catalog::creator::add_photo(&ctx.p, &ctx.creator, &s, video.clone(), Default::default()).await.unwrap();
    let uri = format!("/api/photos/{photo}/image");
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let total = video.len();

    let r = send(&ctx, "GET", &uri, Some(&cookie), None, Vec::new(), &[("range", "bytes=100-199")]).await;
    assert_eq!((r.status, r.bytes.as_slice()), (StatusCode::PARTIAL_CONTENT, &video[100..200]));
    assert_eq!(r.header("content-range"), Some(format!("bytes 100-199/{total}").as_str()));
    assert_eq!((r.header("content-type"), r.header("content-length")), (Some("video/mp4"), Some("100")));
    let r = send(&ctx, "GET", &uri, Some(&cookie), None, Vec::new(), &[("range", "bytes=0-")]).await;
    assert_eq!(r.bytes.len(), 1024 * 1024);
    let r = send(&ctx, "GET", &uri, Some(&cookie), None, Vec::new(), &[("range", "bytes=-10")]).await;
    assert_eq!(r.bytes, video[total - 10..]);
    let r = send(&ctx, "GET", &uri, Some(&cookie), None, Vec::new(), &[("range", "bytes=5000000-")]).await;
    assert_eq!((r.status, r.header("content-range")), (StatusCode::RANGE_NOT_SATISFIABLE, Some(format!("bytes */{total}").as_str())));
    let r = send(&ctx, "GET", &uri, Some(&cookie), None, Vec::new(), &[("range", "bytes=200-100")]).await;
    assert_eq!(r.status, StatusCode::RANGE_NOT_SATISFIABLE);
    let r = send(&ctx, "GET", &uri, Some(&cookie), None, Vec::new(), &[("range", "bytes=10-9999999")]).await;
    assert_eq!(r.bytes.len(), total - 10);
    // An empty or malformed range serves the whole file.
    assert_eq!(send(&ctx, "GET", &uri, Some(&cookie), None, Vec::new(), &[("range", "bytes=-")]).await.bytes.len(), total);
    assert_eq!(send(&ctx, "GET", &uri, Some(&cookie), None, Vec::new(), &[("range", "items=0-5")]).await.status, StatusCode::OK);
}

/// A seeded photo without a stored file is drawn as a placeholder SVG, never cached.
#[tokio::test]
async fn seeded_photos_get_a_placeholder() {
    let ctx = setup().await;
    let demo = create_demo_series(&ctx.p.pool, "", None).await;
    let cookie = cookie_for(&ctx, &demo.creator_user_id).await;
    let (id, number): (String, i32) = sqlx::query_as(r#"SELECT "id", "number" FROM "Photo" WHERE "rarity" = 'LEGENDARY' AND "isBonus" = false"#).fetch_one(&ctx.p.pool).await.unwrap();
    let r = get(&ctx, &format!("/api/photos/{id}/image"), Some(&cookie)).await;
    assert_eq!((r.header("content-type"), r.header("cache-control"), r.header("vary")), (Some("image/svg+xml"), Some("no-store"), Some("Cookie")));
    assert_eq!(String::from_utf8(r.bytes).unwrap(), catalog::placeholder_art::placeholder_svg(i64::from(number), true));
}

/// Teasers: only photos marked as preview, of a collection on sale (or one's own), never hidden nor waiting for review;
/// moderators see all.
#[tokio::test]
async fn teasers_are_served_for_collections_on_sale() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "COMMON"], false).await;
    let photo = photos(&ctx, &s).await[0].0.clone();
    let uri = format!("/api/photos/{photo}/preview");
    let (buyer, creator) = (cookie_for(&ctx, &ctx.buyer).await, cookie_for(&ctx, &ctx.creator).await);
    assert_eq!(get(&ctx, &uri, Some(&creator)).await.status, StatusCode::NOT_FOUND); // not a teaser
    exec(&ctx, &format!(r#"UPDATE "Photo" SET "isPreview" = true WHERE "id" = '{photo}'"#)).await;
    let r = get(&ctx, &uri, Some(&creator)).await;
    assert_eq!((r.status, r.header("content-type"), r.header("cache-control")), (StatusCode::OK, Some("image/webp"), Some("private, max-age=3600")));
    assert_eq!(get(&ctx, &uri, Some(&buyer)).await.status, StatusCode::NOT_FOUND); // draft
    create_case(&ctx.p, &ctx.creator, &s, CaseInput { name: "Std".into(), price_cents: 300.0, bundle_price_cents: 2500.0, rates: None, pity: None }).await.unwrap();
    publish_live(&ctx, &s).await;
    assert_eq!(get(&ctx, &uri, Some(&buyer)).await.bytes, r.bytes);
    exec(&ctx, r#"UPDATE "Creator" SET "active" = false"#).await;
    assert_eq!(get(&ctx, &uri, Some(&buyer)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(get(&ctx, &uri, Some(&admin_cookie(&ctx).await)).await.status, StatusCode::OK);
    // A photo waiting for review is never a teaser.
    exec(&ctx, &format!(r#"UPDATE "Photo" SET "pendingAt" = now() WHERE "id" = '{photo}'"#)).await;
    assert_eq!(get(&ctx, &uri, Some(&creator)).await.status, StatusCode::NOT_FOUND);
    exec(&ctx, &format!(r#"UPDATE "Photo" SET "pendingAt" = NULL, "hiddenAt" = now() WHERE "id" = '{photo}'"#)).await;
    assert_eq!(get(&ctx, &uri, Some(&creator)).await.status, StatusCode::NOT_FOUND);

    // A seeded teaser has no file: placeholder SVG (cached privately for an hour).
    let demo = create_demo_series(&ctx.p.pool, "_d", None).await;
    let preview_id: String = sqlx::query_scalar(r#"SELECT "id" FROM "Photo" WHERE "seriesId" = $1 AND "isPreview" = true LIMIT 1"#).bind(&demo.series_id).fetch_one(&ctx.p.pool).await.unwrap();
    let r = get(&ctx, &format!("/api/photos/{preview_id}/preview"), Some(&buyer)).await;
    assert_eq!((r.header("content-type"), r.header("cache-control")), (Some("image/svg+xml"), Some("private, max-age=3600")));
}

/// Covers: a draft only for its creator; the stored cover once set; a suspended collection shows the placeholder to
/// members but the real cover to its creator and moderators.
#[tokio::test]
async fn collection_covers() {
    let ctx = setup().await;
    let (s, slug) = catalog::creator::create_series(&ctx.p, &ctx.creator, "Covers", None).await.unwrap();
    let uri = format!("/api/series/{slug}/cover");
    let (buyer, creator) = (cookie_for(&ctx, &ctx.buyer).await, cookie_for(&ctx, &ctx.creator).await);
    assert_eq!(get(&ctx, &uri, Some(&buyer)).await.status, StatusCode::NOT_FOUND);
    let r = get(&ctx, &uri, Some(&creator)).await;
    assert_eq!((r.header("content-type"), r.header("cache-control")), (Some("image/svg+xml"), Some("private, max-age=300")));
    assert_eq!(String::from_utf8(r.bytes).unwrap(), catalog::placeholder_art::placeholder_cover(&slug));
    catalog::creator::set_cover(&ctx.p, &ctx.creator, &s, png(4)).await.unwrap();
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'LIVE' WHERE "id" = '{s}'"#)).await;
    let r = get(&ctx, &uri, Some(&buyer)).await;
    assert_eq!((r.header("content-type"), r.header("x-content-type-options")), (Some("image/webp"), Some("nosniff")));
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'SUSPENDED' WHERE "id" = '{s}'"#)).await;
    assert_eq!(get(&ctx, &uri, Some(&buyer)).await.header("content-type"), Some("image/svg+xml"));
    assert_eq!(get(&ctx, &uri, Some(&creator)).await.header("content-type"), Some("image/webp"));
    assert_eq!(get(&ctx, &uri, Some(&admin_cookie(&ctx).await)).await.header("content-type"), Some("image/webp"));
    assert_eq!(get(&ctx, "/api/series/nope/cover", Some(&buyer)).await.status, StatusCode::NOT_FOUND);
}

/// The search and the favourites over HTTP: shapes, star / un-star, 404, bad parameters, rate limit, same origin.
#[tokio::test]
async fn search_and_favourites_routes() {
    let ctx = setup().await;
    create_demo_series(&ctx.p.pool, "", None).await;
    for method in ["PUT", "DELETE"] {
        assert_eq!(send(&ctx, method, "/api/me/favourites/golden-hour", None, None, Vec::new(), &[]).await.status, StatusCode::UNAUTHORIZED);
    }
    let cookie = cookie_for(&ctx, &ctx.buyer).await;
    let r = get(&ctx, "/api/search?q=golden&type=all&maxCents=300&sort=price_asc", Some(&cookie)).await;
    assert_eq!(r.status, StatusCode::OK);
    let v = r.json();
    assert_eq!((v["cases"][0]["slug"].clone(), v["series"][0]["caseSlug"].clone(), v["creators"].clone()), (json!("golden-hour"), json!("golden-hour"), json!([])));
    assert_eq!((v["total"].clone(), v["sort"].clone()), (json!({ "creators": 0, "series": 1, "cases": 1 }), json!("price_asc")));
    assert_eq!(v["cases"][0]["favouritedAt"], json!(null));
    let bad = get(&ctx, "/api/search?type=photos", Some(&cookie)).await;
    assert_eq!((bad.status, bad.code()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")));

    let put = send(&ctx, "PUT", "/api/me/favourites/golden-hour", Some(&cookie), None, Vec::new(), &[]).await;
    assert_eq!((put.status, put.json()), (StatusCode::OK, json!({ "favourite": true, "count": 1 })));
    let list = get(&ctx, "/api/me/favourites", Some(&cookie)).await.json();
    assert_eq!((list["count"].clone(), list["cases"][0]["slug"].clone(), list["cases"][0]["onSale"].clone()), (json!(1), json!("golden-hour"), json!(true)));
    assert_eq!(get(&ctx, "/api/search?favourites=1", Some(&cookie)).await.json()["sort"], "recent");
    let del = send(&ctx, "DELETE", "/api/me/favourites/golden-hour", Some(&cookie), None, Vec::new(), &[]).await;
    assert_eq!(del.json(), json!({ "favourite": false, "count": 0 }));
    assert_eq!(send(&ctx, "PUT", "/api/me/favourites/nope", Some(&cookie), None, Vec::new(), &[]).await.status, StatusCode::NOT_FOUND);
    // Un-starring an unknown slug answers like any other un-star.
    assert_eq!(send(&ctx, "DELETE", "/api/me/favourites/nope", Some(&cookie), None, Vec::new(), &[]).await.json(), json!({ "favourite": false, "count": 0 }));
    assert_eq!(get(&ctx, "/api/me/favourites", Some(&cookie)).await.json()["slugs"], json!([]));
    let evil = send(&ctx, "PUT", "/api/me/favourites/golden-hour", Some(&cookie), None, Vec::new(), &[("origin", "https://evil.example")]).await;
    assert_eq!((evil.status, evil.code()), (StatusCode::FORBIDDEN, json!("FORBIDDEN_ORIGIN")));

    // 300 stars an hour per member (the requests above count).
    exec(&ctx, &format!(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT 'favourite:{}', now() FROM generate_series(1, 300)"#, ctx.buyer)).await;
    let limited = send(&ctx, "PUT", "/api/me/favourites/golden-hour", Some(&cookie), None, Vec::new(), &[]).await;
    assert_eq!((limited.status, limited.code()), (StatusCode::TOO_MANY_REQUESTS, json!("RATE_LIMITED")));

    // The search: 120 a minute per member (the requests above count), then 429; another member is not affected.
    exec(&ctx, &format!(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT 'search:{}', now() FROM generate_series(1, 120)"#, ctx.buyer)).await;
    let limited = get(&ctx, "/api/search", Some(&cookie)).await;
    assert_eq!((limited.status, limited.code()), (StatusCode::TOO_MANY_REQUESTS, json!("RATE_LIMITED")));
    let other = new_user(&ctx.p, "o@test.local", "o").await;
    assert_eq!(get(&ctx, "/api/search", Some(&cookie_for(&ctx, &other).await)).await.status, StatusCode::OK);
}

/* ---------- Private media links (flag `privateMedia`) ---------- */

/// A stored photo owned by the buyer: its id and its plain URL.
async fn owned_photo(ctx: &Ctx) -> (String, String) {
    let (photo, _) = stored_photo(ctx).await;
    exec(ctx, &format!(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") VALUES ('{}', '{photo}', 1, 'DRAW')"#, ctx.buyer)).await;
    let uri = format!("/api/photos/{photo}/image");
    (photo, uri)
}

/// The URL the services hand to `user` right now.
async fn url_for(ctx: &Ctx, photo: &str, size: MediaSize, user: &str) -> String {
    MediaUrls::for_user(&ctx.p, user).await.unwrap().photo_sized(photo, size)
}

/// Flag off (default): plain URLs, any signature ignored, the photo cached a day as before; a non-holder still gets 404.
#[tokio::test]
async fn private_media_off_keeps_plain_urls() {
    let ctx = setup().await;
    let (photo, uri) = owned_photo(&ctx).await;
    assert_eq!(url_for(&ctx, &photo, MediaSize::Thumb, &ctx.buyer).await, format!("{uri}?size=thumb"));
    let buyer = cookie_for(&ctx, &ctx.buyer).await;
    let r = get(&ctx, &uri, Some(&buyer)).await;
    assert_eq!((r.status, r.header("cache-control")), (StatusCode::OK, Some("private, max-age=86400, immutable")));
    assert_eq!(get(&ctx, &format!("{uri}?exp=1&sig=nope"), Some(&buyer)).await.status, StatusCode::OK);
    let other = cookie_for(&ctx, &new_user(&ctx.p, "o@test.local", "other").await).await;
    assert_eq!(get(&ctx, &uri, Some(&other)).await.status, StatusCode::NOT_FOUND);
}

/// Flag on: the owner's signed URL is served (short private cache, no `immutable`, `Vary: Cookie`); a signature made for
/// another member, for another size, expired, tampered or missing is a 403; a non-holder with their own signature keeps
/// 404; the session still comes first (401). The collection hands out the same signed URLs.
#[tokio::test]
async fn private_media_on_requires_a_valid_signature() {
    let ctx = setup().await;
    let (photo, uri) = owned_photo(&ctx).await;
    set_flag(&ctx, "privateMedia", true).await;
    let buyer = cookie_for(&ctx, &ctx.buyer).await;
    let full = url_for(&ctx, &photo, MediaSize::Full, &ctx.buyer).await;
    let thumb = url_for(&ctx, &photo, MediaSize::Thumb, &ctx.buyer).await;
    assert!(full.starts_with(&format!("{uri}?exp=")) && full.contains("&sig="), "{full}");
    assert!(thumb.starts_with(&format!("{uri}?size=thumb&exp=")), "{thumb}");
    for url in [&full, &thumb] {
        let r = get(&ctx, url, Some(&buyer)).await;
        assert_eq!(r.status, StatusCode::OK, "{url}");
        let cc = r.header("cache-control").unwrap().to_string();
        let max_age: i64 = cc.strip_prefix("private, max-age=").unwrap_or_else(|| panic!("{cc}")).parse().unwrap();
        assert!((0..=3600).contains(&max_age), "{cc}");
        assert_eq!(r.header("vary"), Some("Cookie"));
    }

    let other_id = new_user(&ctx.p, "o@test.local", "other").await;
    let other = cookie_for(&ctx, &other_id).await;
    assert_eq!(get(&ctx, &full, Some(&other)).await.status, StatusCode::FORBIDDEN);
    assert_eq!(get(&ctx, &full.replace('?', "?size=thumb&"), Some(&buyer)).await.status, StatusCode::FORBIDDEN);
    let key = media_key(&ctx.p).unwrap();
    let expired = signed_media_url(&key, &photo, MediaSize::Full, &ctx.buyer, ctx.p.clock.now_millis() - 3 * 3600 * 1000);
    assert_eq!(get(&ctx, &expired, Some(&buyer)).await.status, StatusCode::FORBIDDEN);
    let sig = full.split("sig=").nth(1).unwrap();
    let flipped = format!("{}{}", &sig[..sig.len() - 1], if sig.ends_with('A') { 'B' } else { 'A' });
    assert_eq!(get(&ctx, &full.replace(sig, &flipped), Some(&buyer)).await.status, StatusCode::FORBIDDEN);
    let r = get(&ctx, &uri, Some(&buyer)).await;
    assert_eq!((r.status, r.code()), (StatusCode::FORBIDDEN, json!("FORBIDDEN")));
    assert_eq!(get(&ctx, &url_for(&ctx, &photo, MediaSize::Full, &other_id).await, Some(&other)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(get(&ctx, &full, None).await.status, StatusCode::UNAUTHORIZED);

    // What the collection hands out is that signed URL.
    let slug: String = sqlx::query_scalar(r#"SELECT s."slug" FROM "Series" s JOIN "Photo" p ON p."seriesId" = s."id" WHERE p."id" = $1"#).bind(&photo).fetch_one(&ctx.p.pool).await.unwrap();
    exec(&ctx, r#"UPDATE "Series" SET "status" = 'LIVE'"#).await;
    let col = economy::Economy::new(ctx.p.clone()).get_collection(&ctx.buyer, &slug).await.unwrap();
    let p = col.photos.iter().find(|p| p.id == photo).unwrap();
    assert_eq!((p.image_url.as_deref(), p.thumb_url.as_deref()), (Some(full.as_str()), Some(thumb.as_str())));
}

/// Flag on: an unsigned URL is refused once PRIVATE_MEDIA_GRACE_UNTIL is past (or unset), and served, not cached, before
/// it; a bad signature is refused even during the grace period.
#[tokio::test]
async fn private_media_grace_period() {
    for (grace, unsigned) in [(None, StatusCode::FORBIDDEN), (Some(-60), StatusCode::FORBIDDEN), (Some(3600), StatusCode::OK)] {
        let until = grace.map(|s| (chrono::Utc::now() + chrono::Duration::seconds(s)).to_rfc3339());
        let ctx = setup_with(|s| match &until { Some(u) => s.with("PRIVATE_MEDIA_GRACE_UNTIL", u), None => s }).await;
        let (_, uri) = owned_photo(&ctx).await;
        set_flag(&ctx, "privateMedia", true).await;
        let buyer = cookie_for(&ctx, &ctx.buyer).await;
        let r = get(&ctx, &uri, Some(&buyer)).await;
        assert_eq!(r.status, unsigned, "{until:?}");
        if unsigned == StatusCode::OK {
            assert_eq!(r.header("cache-control"), Some("private, no-store"));
        }
        assert_eq!(get(&ctx, &format!("{uri}?exp=1&sig=x"), Some(&buyer)).await.status, StatusCode::FORBIDDEN);
    }
}

/// A hidden photo is served to moderators only (`may_moderate`): with SUPER_ADMIN_EMAIL set, another ADMIN is not one.
#[tokio::test]
async fn hidden_photos_are_for_moderators_only() {
    for on in [false, true] {
        let ctx = setup_with(|s| s.with("SUPER_ADMIN_EMAIL", "admin@test.local")).await;
        let (photo, _) = owned_photo(&ctx).await;
        set_flag(&ctx, "privateMedia", on).await;
        exec(&ctx, &format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{photo}'"#)).await;
        let admin = new_user(&ctx.p, "admin@test.local", "admin").await;
        let admin2 = new_user(&ctx.p, "admin2@test.local", "admin2").await;
        exec(&ctx, r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "username" IN ('admin', 'admin2')"#).await;
        for (user, status) in [(&ctx.buyer, StatusCode::NOT_FOUND), (&admin2, StatusCode::NOT_FOUND), (&admin, StatusCode::OK)] {
            let url = url_for(&ctx, &photo, MediaSize::Full, user).await;
            assert_eq!(get(&ctx, &url, Some(&cookie_for(&ctx, user).await)).await.status, status, "flag {on}, {user}");
        }
    }
}

/// Previews and covers stay unsigned with the flag on.
#[tokio::test]
async fn previews_and_covers_need_no_signature() {
    let ctx = setup().await;
    set_flag(&ctx, "privateMedia", true).await;
    let demo = create_demo_series(&ctx.p.pool, "", None).await;
    let buyer = cookie_for(&ctx, &ctx.buyer).await;
    let preview: String = sqlx::query_scalar(r#"SELECT "id" FROM "Photo" WHERE "seriesId" = $1 AND "isPreview" = true LIMIT 1"#).bind(&demo.series_id).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!(get(&ctx, &format!("/api/photos/{preview}/preview"), Some(&buyer)).await.status, StatusCode::OK);
    assert_eq!(get(&ctx, "/api/series/golden-hour/cover", Some(&buyer)).await.status, StatusCode::OK);
}

/// Flag on: byte ranges (video seeking) of a signed URL are served with the short cache, and refused unsigned.
#[tokio::test]
async fn private_media_byte_ranges() {
    let ctx = setup().await;
    let (photo, uri) = owned_photo(&ctx).await;
    set_flag(&ctx, "privateMedia", true).await;
    let buyer = cookie_for(&ctx, &ctx.buyer).await;
    let url = url_for(&ctx, &photo, MediaSize::Full, &ctx.buyer).await;
    let r = send(&ctx, "GET", &url, Some(&buyer), None, Vec::new(), &[("range", "bytes=0-9")]).await;
    assert_eq!((r.status, r.bytes.len()), (StatusCode::PARTIAL_CONTENT, 10));
    assert!(r.header("content-range").unwrap().starts_with("bytes 0-9/"));
    assert!(r.header("cache-control").unwrap().starts_with("private, max-age="));
    assert_eq!(send(&ctx, "GET", &uri, Some(&buyer), None, Vec::new(), &[("range", "bytes=0-9")]).await.status, StatusCode::FORBIDDEN);
}

/// Flag on: the studio's photo URLs are signed for the creator (served to them, refused to anyone else).
#[tokio::test]
async fn private_media_studio_urls_are_signed_for_the_creator() {
    let ctx = setup().await;
    let (photo, _) = owned_photo(&ctx).await;
    set_flag(&ctx, "privateMedia", true).await;
    let studio = catalog::creator::get_studio(&ctx.p, &ctx.creator).await.unwrap();
    let url = studio.series[0].photos.iter().find(|p| p.id == photo).unwrap().image_url.clone();
    assert!(url.contains("?exp=") && url.contains("&sig="), "{url}");
    assert_eq!(get(&ctx, &url, Some(&cookie_for(&ctx, &ctx.creator).await)).await.status, StatusCode::OK);
    assert_eq!(get(&ctx, &url, Some(&cookie_for(&ctx, &ctx.buyer).await)).await.status, StatusCode::FORBIDDEN);
}

/// `GET /api/photos/{id}/url`: a fresh URL for the signed-in member (plain while the flag is off); no access by itself.
#[tokio::test]
async fn fresh_photo_urls() {
    let ctx = setup().await;
    let (photo, uri) = owned_photo(&ctx).await;
    let buyer = cookie_for(&ctx, &ctx.buyer).await;
    let fresh = |q: &'static str| format!("/api/photos/{photo}/url{q}");
    assert_eq!(get(&ctx, &fresh("?size=thumb"), Some(&buyer)).await.json(), json!({ "url": format!("{uri}?size=thumb") }));
    set_flag(&ctx, "privateMedia", true).await;
    let r = get(&ctx, &fresh("?size=thumb"), Some(&buyer)).await;
    assert_eq!(r.header("cache-control"), Some("no-store"));
    let url = r.json()["url"].as_str().unwrap().to_string();
    assert_eq!(url, url_for(&ctx, &photo, MediaSize::Thumb, &ctx.buyer).await);
    assert_eq!(get(&ctx, &url, Some(&buyer)).await.status, StatusCode::OK);
    let other_id = new_user(&ctx.p, "o@test.local", "other").await;
    let other = cookie_for(&ctx, &other_id).await;
    let theirs = get(&ctx, &fresh(""), Some(&other)).await.json()["url"].as_str().unwrap().to_string();
    assert_eq!(get(&ctx, &theirs, Some(&other)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(get(&ctx, &fresh(""), None).await.status, StatusCode::UNAUTHORIZED);
}

/// Start-up warning about PRIVATE_MEDIA_GRACE_UNTIL: invalid, or more than 7 days away.
#[tokio::test]
async fn grace_period_warnings() {
    let now = chrono::Utc::now();
    for (value, warns) in [(None, None), (Some("2026-12-01".to_string()), Some("not an RFC 3339")), (Some((now + chrono::Duration::days(2)).to_rfc3339()), None), (Some((now + chrono::Duration::days(30)).to_rfc3339()), Some("more than 7 days"))] {
        let ctx = setup_with(|s| match &value { Some(v) => s.with("PRIVATE_MEDIA_GRACE_UNTIL", v), None => s }).await;
        let w = platform::media_url::media_grace_warning(&ctx.p, ctx.p.clock.now_millis());
        match warns {
            Some(text) => assert!(w.as_deref().is_some_and(|w| w.contains(text)), "{value:?}: {w:?}"),
            None => assert_eq!(w, None, "{value:?}"),
        }
    }
}

/// Authorization audit: a collection in review: its cover and starring its case answer only its creator (and, for the
/// cover, the moderators); another member gets a 404, as for a draft.
#[tokio::test]
async fn a_collection_in_review_is_only_for_its_creator_and_moderators() {
    let ctx = setup().await;
    let (s, slug) = catalog::creator::create_series(&ctx.p, &ctx.creator, "Review", None).await.unwrap();
    catalog::creator::set_cover(&ctx.p, &ctx.creator, &s, png(4)).await.unwrap();
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'IN_REVIEW' WHERE "id" = '{s}'"#)).await;
    let uri = format!("/api/series/{slug}/cover");
    let (buyer, creator) = (cookie_for(&ctx, &ctx.buyer).await, cookie_for(&ctx, &ctx.creator).await);
    assert_eq!(get(&ctx, &uri, Some(&buyer)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(get(&ctx, &uri, Some(&creator)).await.header("content-type"), Some("image/webp"));
    assert_eq!(get(&ctx, &uri, Some(&admin_cookie(&ctx).await)).await.header("content-type"), Some("image/webp"));

    let demo = create_demo_series(&ctx.p.pool, "", None).await;
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'IN_REVIEW' WHERE "id" = '{}'"#, demo.series_id)).await;
    let star = format!("/api/me/favourites/{}", demo.case_slug);
    assert_eq!(send(&ctx, "PUT", &star, Some(&buyer), None, Vec::new(), &[]).await.status, StatusCode::NOT_FOUND);
    let own = cookie_for(&ctx, &demo.creator_user_id).await;
    assert_eq!(send(&ctx, "PUT", &star, Some(&own), None, Vec::new(), &[]).await.status, StatusCode::OK);
}
