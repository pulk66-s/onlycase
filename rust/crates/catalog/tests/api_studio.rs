//! # Feature: the creator studio over HTTP (`/api/creator/**`)
//!
//! Same paths, bodies, statuses and JSON as the Next.js routes: `{ ok: true }` for most writes, `{ id, slug }` for a new
//! collection or drop, `{ id, number }` for a new photo, `{ ratesReset }` for rarities. Check order: the `studio` flag
//! (for enabling creator mode and creating a collection), then the session, then the upload rate limit (120 per hour),
//! then the body (zod: 400 `INVALID_BODY`; a body that is not JSON: 400 `INVALID_JSON`; not multipart: 500 as in Node), then the rules.
//! Error messages come back in the member's language (`oc_locale` cookie).
//!
//! ## What is tested
//! The studio handlers of `catalog::http` (src/http.rs) over the services of src/creator.rs.
//!
//! ## How
//! Real requests through the router with the common layers (`common::send`), JSON and multipart bodies built in the
//! test, the database read back in SQL.

mod common;

use axum::http::StatusCode;
use common::*;
use serde_json::{json, Value};

async fn creator_cookie(ctx: &Ctx) -> String {
    cookie_for(ctx, &ctx.creator).await
}

async fn new_series(ctx: &Ctx, cookie: &str) -> String {
    let r = json_req(ctx, "POST", "/api/creator/series", Some(cookie), json!({ "title": "Via API", "description": "d" })).await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.json());
    r.json()["id"].as_str().unwrap().to_string()
}

/// Every studio route answers 401 without a session (the `studio` flag being on).
#[tokio::test]
async fn every_studio_route_needs_a_session() {
    let ctx = setup().await;
    let routes = [
        ("POST", "/api/creator/enable"),
        ("POST", "/api/creator/disable"),
        ("GET", "/api/creator/dashboard"),
        ("PUT", "/api/creator/public-page"),
        ("POST", "/api/creator/series"),
        ("PATCH", "/api/creator/series/x"),
        ("DELETE", "/api/creator/series/x"),
        ("POST", "/api/creator/series/x/cases"),
        ("POST", "/api/creator/series/x/cover"),
        ("POST", "/api/creator/series/x/photos"),
        ("POST", "/api/creator/series/x/publish"),
        ("DELETE", "/api/creator/series/x/publish"),
        ("PUT", "/api/creator/series/x/rarities"),
        ("PATCH", "/api/creator/cases/x"),
        ("DELETE", "/api/creator/cases/x"),
        ("PATCH", "/api/creator/photos/x"),
        ("DELETE", "/api/creator/photos/x"),
    ];
    for (method, uri) in routes {
        let r = send(&ctx, method, uri, None, Some("application/json"), b"{}".to_vec(), &[]).await;
        assert_eq!((r.status, r.code()), (StatusCode::UNAUTHORIZED, json!("UNAUTHENTICATED")), "{method} {uri}");
    }
}

/// With the `studio` flag off, enabling creator mode and creating a collection answer 503, before the session check.
#[tokio::test]
async fn the_studio_flag_closes_enabling_and_new_collections() {
    let ctx = setup().await;
    set_flag(&ctx, "studio", false).await;
    for uri in ["/api/creator/enable", "/api/creator/series"] {
        let r = json_req(&ctx, "POST", uri, None, json!({})).await;
        assert_eq!((r.status, r.code()), (StatusCode::SERVICE_UNAVAILABLE, json!("FEATURE_DISABLED")), "{uri}");
    }
    // The rest of the studio keeps working.
    let cookie = creator_cookie(&ctx).await;
    assert_eq!(json_req(&ctx, "PUT", "/api/creator/public-page", Some(&cookie), json!({ "enabled": false })).await.status, StatusCode::OK);
}

/// `POST /api/creator/enable`: body checked (handle ≤ 40, name ≤ 80, bio ≤ 400 or null, acceptTerms boolean), then the
/// rules, with messages translated for a French member.
#[tokio::test]
async fn enabling_creator_mode() {
    let ctx = setup().await;
    let cookie = cookie_for(&ctx, &ctx.buyer).await;
    for bad in [json!({ "handle": "bob", "displayName": "Bob" }), json!({ "handle": "x".repeat(41), "displayName": "Bob", "acceptTerms": true }), json!({ "handle": "bob", "displayName": "Bob", "bio": 3, "acceptTerms": true }), json!([])] {
        let r = json_req(&ctx, "POST", "/api/creator/enable", Some(&cookie), bad.clone()).await;
        assert_eq!((r.status, r.code()), (StatusCode::BAD_REQUEST, json!("INVALID_BODY")), "{bad}");
    }
    let r = send(&ctx, "POST", "/api/creator/enable", Some(&cookie), Some("application/json"), b"{nope".to_vec(), &[]).await;
    assert_eq!((r.status, r.code()), (StatusCode::BAD_REQUEST, json!("INVALID_JSON")));

    let fr = format!("{cookie}; oc_locale=fr");
    let r = json_req(&ctx, "POST", "/api/creator/enable", Some(&fr), json!({ "handle": "lea_x", "displayName": "Bob", "bio": null, "acceptTerms": true })).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(r.code(), json!("HANDLE_TAKEN"));
    assert_ne!(r.json()["error"]["message"], "This handle is already taken."); // translated
    let r = json_req(&ctx, "POST", "/api/creator/enable", Some(&cookie), json!({ "handle": "bob_c", "displayName": "Bob", "acceptTerms": true })).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "ok": true })));
    assert_eq!(scalar_str(&ctx, &format!(r#"SELECT "handle" FROM "Creator" WHERE "userId" = '{}'"#, ctx.buyer)).await, "bob_c");
    let r = json_req(&ctx, "POST", "/api/creator/disable", Some(&cookie), json!({})).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "ok": true })));
}

/// Collections: create (`{ id, slug }`), rename, clear the description with `null`, delete; validation errors.
#[tokio::test]
async fn collections_over_http() {
    let ctx = setup().await;
    let cookie = creator_cookie(&ctx).await;
    let r = json_req(&ctx, "POST", "/api/creator/series", Some(&cookie), json!({ "title": "Mes photos" })).await;
    assert_eq!(r.status, StatusCode::OK);
    let (id, slug) = (r.json()["id"].as_str().unwrap().to_string(), r.json()["slug"].as_str().unwrap().to_string());
    assert!(slug.starts_with("mes-photos-"));
    for bad in [json!({}), json!({ "title": "t".repeat(121) }), json!({ "title": "ok", "description": "d".repeat(1001) })] {
        assert_eq!(json_req(&ctx, "POST", "/api/creator/series", Some(&cookie), bad).await.status, StatusCode::BAD_REQUEST);
    }
    let r = json_req(&ctx, "POST", "/api/creator/series", Some(&cookie), json!({ "title": "x" })).await;
    assert_eq!((r.status, r.json()["error"]["message"].clone()), (StatusCode::BAD_REQUEST, json!("Title: 2 to 60 characters.")));

    let uri = format!("/api/creator/series/{id}");
    assert_eq!(json_req(&ctx, "PATCH", &uri, Some(&cookie), json!({ "description": "kept" })).await.status, StatusCode::OK);
    assert_eq!(json_req(&ctx, "PATCH", &uri, Some(&cookie), json!({ "title": "Renamed" })).await.status, StatusCode::OK);
    let (title, desc): (String, Option<String>) = sqlx::query_as(r#"SELECT "title", "description" FROM "Series" WHERE "id" = $1"#).bind(&id).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!((title.as_str(), desc.as_deref()), ("Renamed", Some("kept")));
    assert_eq!(json_req(&ctx, "PATCH", &uri, Some(&cookie), json!({ "description": null })).await.status, StatusCode::OK);
    assert_eq!(scalar_i64(&ctx, &format!(r#"SELECT count(*) FROM "Series" WHERE "id" = '{id}' AND "description" IS NULL"#)).await, 1);
    assert_eq!(json_req(&ctx, "PATCH", &uri, Some(&cookie), json!({ "title": null })).await.status, StatusCode::BAD_REQUEST);
    let r = send(&ctx, "DELETE", &uri, Some(&cookie), None, Vec::new(), &[]).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "ok": true })));
    let r = send(&ctx, "DELETE", &uri, Some(&cookie), None, Vec::new(), &[]).await;
    assert_eq!((r.status, r.code()), (StatusCode::NOT_FOUND, json!("NOT_FOUND")));
    // Not a creator: 403 CREATOR_REQUIRED.
    let buyer = cookie_for(&ctx, &ctx.buyer).await;
    let r = json_req(&ctx, "POST", "/api/creator/series", Some(&buyer), json!({ "title": "Mine" })).await;
    assert_eq!((r.status, r.code()), (StatusCode::FORBIDDEN, json!("CREATOR_REQUIRED")));
}

/// Photos by multipart: `file` required (a text field named file is not a file), `title` ≤ 60, `rarity` ≤ 24,
/// `isBonus` "true"/"false"; the answer is `{ id, number }`; edit and delete.
#[tokio::test]
async fn photos_over_http() {
    let ctx = setup().await;
    let cookie = creator_cookie(&ctx).await;
    let s = new_series(&ctx, &cookie).await;
    let uri = format!("/api/creator/series/{s}/photos");
    let image = png(1);
    let upload = |fields: Vec<(&'static str, Option<&'static str>, Vec<u8>)>| {
        let refs: Vec<(&str, Option<&str>, &[u8])> = fields.iter().map(|(n, f, d)| (*n, *f, d.as_slice())).collect();
        multipart(&refs)
    };
    let (ct, body) = upload(vec![("file", Some("a.png"), image.clone()), ("title", None, b"Sunset".to_vec()), ("rarity", None, b"RARE".to_vec())]);
    let r = send(&ctx, "POST", &uri, Some(&cookie), Some(&ct), body, &[]).await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.json());
    assert_eq!(r.json()["number"], 1);
    let photo = r.json()["id"].as_str().unwrap().to_string();
    let (title, rarity): (String, String) = sqlx::query_as(r#"SELECT "title", "rarity" FROM "Photo" WHERE "id" = $1"#).bind(&photo).fetch_one(&ctx.p.pool).await.unwrap();
    assert_eq!((title.as_str(), rarity.as_str()), ("Sunset", "RARE"));

    let (ct, body) = upload(vec![("file", Some("b.png"), image.clone()), ("isBonus", None, b"true".to_vec())]);
    let r = send(&ctx, "POST", &uri, Some(&cookie), Some(&ct), body, &[]).await;
    assert_eq!(scalar_str(&ctx, &format!(r#"SELECT "rarity" FROM "Photo" WHERE "id" = '{}'"#, r.json()["id"].as_str().unwrap())).await, "LEGENDARY");

    let (ct, body) = upload(vec![("file", None, b"not a file".to_vec())]);
    let r = send(&ctx, "POST", &uri, Some(&cookie), Some(&ct), body, &[]).await;
    assert_eq!((r.status, r.json()["error"]["message"].clone()), (StatusCode::BAD_REQUEST, json!("No file received.")));
    let (ct, body) = upload(vec![("file", Some("c.png"), image.clone()), ("isBonus", None, b"maybe".to_vec())]);
    assert_eq!(send(&ctx, "POST", &uri, Some(&cookie), Some(&ct), body, &[]).await.code(), json!("INVALID_BODY"));
    let (ct, body) = upload(vec![("file", Some("c.png"), image.clone()), ("title", None, vec![b't'; 61])]);
    assert_eq!(send(&ctx, "POST", &uri, Some(&cookie), Some(&ct), body, &[]).await.code(), json!("INVALID_BODY"));
    let (ct, body) = upload(vec![("file", Some("c.txt"), b"hello".to_vec())]);
    assert_eq!(send(&ctx, "POST", &uri, Some(&cookie), Some(&ct), body, &[]).await.code(), json!("INVALID_IMAGE"));
    // Not multipart: req.formData() throws in Node.
    let r = json_req(&ctx, "POST", &uri, Some(&cookie), json!({})).await;
    assert_eq!(r.status, StatusCode::INTERNAL_SERVER_ERROR);

    let edit = format!("/api/creator/photos/{photo}");
    assert_eq!(json_req(&ctx, "PATCH", &edit, Some(&cookie), json!({ "title": "Dusk", "isPreview": true })).await.status, StatusCode::OK);
    assert_eq!(json_req(&ctx, "PATCH", &edit, Some(&cookie), json!({ "isBonus": "yes" })).await.code(), json!("INVALID_BODY"));
    assert_eq!(scalar_str(&ctx, &format!(r#"SELECT "title" FROM "Photo" WHERE "id" = '{photo}'"#)).await, "Dusk");
    assert_eq!(send(&ctx, "DELETE", &edit, Some(&cookie), None, Vec::new(), &[]).await.json(), json!({ "ok": true }));
}

/// Uploads (photos and covers) share a limit of 120 per hour per member: the 121st answers 429.
#[tokio::test]
async fn uploads_are_rate_limited() {
    let ctx = setup().await;
    let cookie = creator_cookie(&ctx).await;
    let s = new_series(&ctx, &cookie).await;
    exec(&ctx, &format!(r#"INSERT INTO "RateLimitHit" ("key", "at") SELECT 'upload:{}', now() FROM generate_series(1, 119)"#, ctx.creator)).await;
    let (ct, body) = multipart(&[("file", Some("a.png"), &png(1))]);
    assert_eq!(send(&ctx, "POST", &format!("/api/creator/series/{s}/cover"), Some(&cookie), Some(&ct), body.clone(), &[]).await.json(), json!({ "ok": true }));
    let r = send(&ctx, "POST", &format!("/api/creator/series/{s}/photos"), Some(&cookie), Some(&ct), body, &[]).await;
    assert_eq!((r.status, r.code()), (StatusCode::TOO_MANY_REQUESTS, json!("RATE_LIMITED")));
}

/// Drops: create with optional rates and pity (`{ id, slug }`), validation of the pity object, update with
/// `openingFx: null`, delete.
#[tokio::test]
async fn drops_over_http() {
    let ctx = setup().await;
    let cookie = creator_cookie(&ctx).await;
    let s = make_series(&ctx, &["COMMON", "RARE"], false).await;
    let uri = format!("/api/creator/series/{s}/cases");
    let r = json_req(&ctx, "POST", &uri, Some(&cookie), json!({ "name": "Std", "priceCents": 300, "bundlePriceCents": 2500 })).await;
    assert_eq!(r.status, StatusCode::OK);
    let case_id = r.json()["id"].as_str().unwrap().to_string();
    assert!(r.json()["slug"].as_str().unwrap().starts_with("std-"));
    for bad in [
        json!({ "name": "Std", "priceCents": 3.5, "bundlePriceCents": 2500 }),
        json!({ "name": "Std", "priceCents": 300 }),
        json!({ "name": "Std", "priceCents": 300, "bundlePriceCents": 2500, "rates": [100] }),
        json!({ "name": "Std", "priceCents": 300, "bundlePriceCents": 2500, "pity": { "topHard": null, "guaranteeEvery": null } }),
        json!({ "name": "Std", "priceCents": 300, "bundlePriceCents": 2500, "pity": { "topHard": 1.5, "guaranteeEvery": null, "guaranteeFrom": 1 } }),
    ] {
        assert_eq!(json_req(&ctx, "POST", &uri, Some(&cookie), bad.clone()).await.code(), json!("INVALID_BODY"), "{bad}");
    }
    let r = json_req(&ctx, "POST", &uri, Some(&cookie), json!({ "name": "Std", "priceCents": 50, "bundlePriceCents": 400 })).await;
    assert_eq!((r.status, r.code()), (StatusCode::BAD_REQUEST, json!("INVALID_PRICE")));
    let r = json_req(&ctx, "POST", &uri, Some(&cookie), json!({ "name": "Typed", "priceCents": 300, "bundlePriceCents": 2500, "rates": [50, 0, 50, 0, 0], "pity": { "topHard": null, "guaranteeEvery": 10, "guaranteeFrom": 2 } })).await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.json());

    let edit = format!("/api/creator/cases/{case_id}");
    let theme = serde_json::from_str::<Value>(include_str!("golden.json")).unwrap()["themes"][0]["fx"].clone();
    assert_eq!(json_req(&ctx, "PATCH", &edit, Some(&cookie), json!({ "openingFx": theme, "active": false })).await.json(), json!({ "ok": true }));
    assert!(sqlx::query_scalar::<_, Option<Value>>(r#"SELECT "openingFx" FROM "Case" WHERE "id" = $1"#).bind(&case_id).fetch_one(&ctx.p.pool).await.unwrap().is_some());
    assert_eq!(json_req(&ctx, "PATCH", &edit, Some(&cookie), json!({ "openingFx": null })).await.status, StatusCode::OK);
    assert!(sqlx::query_scalar::<_, Option<Value>>(r#"SELECT "openingFx" FROM "Case" WHERE "id" = $1"#).bind(&case_id).fetch_one(&ctx.p.pool).await.unwrap().is_none());
    assert_eq!(json_req(&ctx, "PATCH", &edit, Some(&cookie), json!({ "active": "no" })).await.code(), json!("INVALID_BODY"));
    assert_eq!(json_req(&ctx, "PATCH", &edit, Some(&cookie), json!({ "openingFx": { "tempo": 9 } })).await.code(), json!("INVALID_INPUT"));
    assert_eq!(send(&ctx, "DELETE", &edit, Some(&cookie), None, Vec::new(), &[]).await.json(), json!({ "ok": true }));
}

/// Rarities (`{ ratesReset }`), publication (`attestRights`), public page switch and the dashboard over HTTP.
#[tokio::test]
async fn rarities_publication_public_page_and_dashboard_over_http() {
    let ctx = setup().await;
    let cookie = creator_cookie(&ctx).await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "COMMON"], false).await;
    let tiers = json!([{ "key": "COMMON", "label": "Base", "color": "#111111", "shards": 1 }, { "label": "Top", "color": "#222222", "shards": 9 }]);
    let r = json_req(&ctx, "PUT", &format!("/api/creator/series/{s}/rarities"), Some(&cookie), json!({ "tiers": tiers })).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "ratesReset": true })));
    for bad in [json!({ "tiers": [tiers[0].clone()] }), json!({ "tiers": tiers, "reassign": { "A": 1 } }), json!({ "tiers": [{ "label": "A", "color": "#12345678", "shards": 1 }, tiers[1].clone()] })] {
        assert_eq!(json_req(&ctx, "PUT", &format!("/api/creator/series/{s}/rarities"), Some(&cookie), bad).await.code(), json!("INVALID_BODY"));
    }

    let publish = format!("/api/creator/series/{s}/publish");
    assert_eq!(json_req(&ctx, "POST", &publish, Some(&cookie), json!({})).await.code(), json!("INVALID_BODY"));
    let r = json_req(&ctx, "POST", &publish, Some(&cookie), json!({ "attestRights": true })).await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, json!("SERIES_NOT_READY")));
    json_req(&ctx, "POST", &format!("/api/creator/series/{s}/cases"), Some(&cookie), json!({ "name": "Std", "priceCents": 300, "bundlePriceCents": 2500 })).await;
    assert_eq!(json_req(&ctx, "POST", &publish, Some(&cookie), json!({ "attestRights": true })).await.json(), json!({ "ok": true }));

    assert_eq!(json_req(&ctx, "PUT", "/api/creator/public-page", Some(&cookie), json!({ "enabled": "yes" })).await.code(), json!("INVALID_BODY"));
    assert_eq!(json_req(&ctx, "PUT", "/api/creator/public-page", Some(&cookie), json!({ "enabled": false })).await.json(), json!({ "ok": true }));
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "Creator" WHERE "publicPage" = false"#).await, 1);

    let d = get(&ctx, "/api/creator/dashboard", Some(&cookie)).await;
    assert_eq!(d.status, StatusCode::OK);
    assert_eq!((d.json()["days"].clone(), d.json()["dailyRevenue"].as_array().unwrap().len()), (json!(30), 30));
    let buyer = cookie_for(&ctx, &ctx.buyer).await;
    assert_eq!(get(&ctx, "/api/creator/dashboard", Some(&buyer)).await.code(), json!("CREATOR_REQUIRED"));
}

/// `DELETE /api/creator/series/{id}/publish` takes a collection back from review: `{ ok: true }`, then 400 with the
/// reason when it is not in review, 404 for someone else's collection.
#[tokio::test]
async fn withdrawing_from_review_over_http() {
    let ctx = setup().await;
    let cookie = creator_cookie(&ctx).await;
    let s = make_series(&ctx, &["COMMON", "COMMON", "COMMON", "COMMON", "RARE"], false).await;
    catalog::creator::create_case(&ctx.p, &ctx.creator, &s, catalog::creator::CaseInput { name: "Std".into(), price_cents: 300.0, bundle_price_cents: 2500.0, rates: None, pity: None })
        .await
        .unwrap();
    catalog::creator::publish_series(&ctx.p, &ctx.creator, &s, true).await.unwrap();
    let uri = format!("/api/creator/series/{s}/publish");
    let other = cookie_for(&ctx, &ctx.buyer).await;
    let r = send(&ctx, "DELETE", &uri, Some(&other), None, Vec::new(), &[]).await;
    assert_eq!(r.status, StatusCode::FORBIDDEN, "not a creator: CREATOR_REQUIRED");
    let r = send(&ctx, "DELETE", &uri, Some(&cookie), None, Vec::new(), &[]).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "ok": true })));
    let r = send(&ctx, "DELETE", &uri, Some(&cookie), None, Vec::new(), &[]).await;
    assert_eq!((r.status, r.json()["error"]["message"].clone()), (StatusCode::BAD_REQUEST, json!("This collection is not being reviewed.")));
}

/* ---------- Upload audit: bodies capped before they are buffered, no orphan cover (src/server/upload-audit.test.ts) ---------- */

/// A PNG of noise, a little over 3 MB: larger than axum's default 2 MB body limit, well under the 12 MB of an image.
fn noisy_png() -> Vec<u8> {
    use rand::RngCore;
    let mut raw = vec![0u8; 1100 * 1000 * 3];
    rand::thread_rng().fill_bytes(&mut raw);
    let img = image::RgbImage::from_raw(1100, 1000, raw).unwrap();
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// Photo: a declared size over the largest video (50 MB + the multipart envelope) is refused unread (400
/// `INVALID_IMAGE`), nothing stored; an honest upload of 3 MB goes through.
#[tokio::test]
async fn photo_bodies_are_capped_before_they_are_buffered() {
    let ctx = setup().await;
    let cookie = creator_cookie(&ctx).await;
    let s = new_series(&ctx, &cookie).await;
    let uri = format!("/api/creator/series/{s}/photos");
    let (ct, body) = multipart(&[("file", Some("a.png"), &png(1))]);
    let over = (catalog::storage::MAX_VIDEO_BYTES + catalog::upload_body::MULTIPART_ENVELOPE_BYTES + 1).to_string();
    let r = send(&ctx, "POST", &uri, Some(&cookie), Some(&ct), body, &[("content-length", &over)]).await;
    assert_eq!((r.status, r.code()), (StatusCode::BAD_REQUEST, json!("INVALID_IMAGE")));
    assert_eq!(r.json()["error"]["message"], json!("Video is empty or too large (50 MB maximum)."));
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "Photo""#).await, 0);
    assert!(!ctx.storage.path().join("photos").exists());

    let big = noisy_png();
    assert!(big.len() > 3 * 1024 * 1024, "{}", big.len());
    let (ct, body) = multipart(&[("file", Some("big.png"), &big), ("title", None, b"Dusk")]);
    let len = body.len().to_string();
    let r = send(&ctx, "POST", &uri, Some(&cookie), Some(&ct), body, &[("content-length", &len)]).await;
    assert_eq!(r.status, StatusCode::OK, "{:?}", r.json());
    assert_eq!(scalar_str(&ctx, r#"SELECT "title" FROM "Photo""#).await, "Dusk");
}

/// Cover: a body streamed without a size (chunked) stops being read past 12 MB + the envelope: an endless body gets its
/// 400 `INVALID_IMAGE` instead of being read forever.
#[tokio::test]
async fn a_streamed_cover_stops_being_read_past_the_limit() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tower::ServiceExt;
    let ctx = setup().await;
    let cookie = creator_cookie(&ctx).await;
    let s = new_series(&ctx, &cookie).await;
    let pulled = Arc::new(AtomicUsize::new(0));
    let counter = pulled.clone();
    let chunks = futures_util::stream::repeat_with(move || {
        counter.fetch_add(1, Ordering::SeqCst);
        Ok::<_, std::io::Error>(axum::body::Bytes::from(vec![0u8; 1024 * 1024]))
    });
    let req = axum::http::Request::builder()
        .method("POST")
        .uri(format!("/api/creator/series/{s}/cover"))
        .header("host", "localhost:4001")
        .header("cookie", &cookie)
        .header("content-type", "multipart/form-data; boundary=----oc-test-boundary")
        .body(axum::body::Body::from_stream(chunks))
        .unwrap();
    let res = app(&ctx).oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let limit_mb = (catalog::storage::MAX_UPLOAD_BYTES + catalog::upload_body::MULTIPART_ENVELOPE_BYTES) / (1024 * 1024);
    assert!(pulled.load(Ordering::SeqCst) <= limit_mb + 2, "{} chunks read", pulled.load(Ordering::SeqCst));
    assert!(!ctx.storage.path().join("covers").exists());
}

/// A cover whose database write fails, or matches no row, leaves no file behind (triggers make the update fail, then skip the row).
#[tokio::test]
async fn a_cover_the_database_refuses_leaves_no_file() {
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON"], false).await;
    exec(&ctx, r#"CREATE FUNCTION oc_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'db down'; END $$ LANGUAGE plpgsql"#).await;
    exec(&ctx, r#"CREATE TRIGGER oc_fail BEFORE UPDATE ON "Series" FOR EACH ROW EXECUTE FUNCTION oc_fail()"#).await;
    assert!(catalog::creator::set_cover(&ctx.p, &ctx.creator, &s, png(2)).await.is_err());
    let covers = ctx.storage.path().join("covers");
    assert_eq!(std::fs::read_dir(&covers).map(|d| d.count()).unwrap_or(0), 0);

    // The collection gone between the ownership check and the update (simulated by a trigger that skips the row):
    // the update matches nothing, NOT_FOUND, and the new file goes too.
    exec(&ctx, r#"DROP TRIGGER oc_fail ON "Series""#).await;
    exec(&ctx, r#"CREATE FUNCTION oc_skip() RETURNS trigger AS $$ BEGIN RETURN NULL; END $$ LANGUAGE plpgsql"#).await;
    exec(&ctx, r#"CREATE TRIGGER oc_skip BEFORE UPDATE ON "Series" FOR EACH ROW EXECUTE FUNCTION oc_skip()"#).await;
    assert_eq!(code(catalog::creator::set_cover(&ctx.p, &ctx.creator, &s, png(3)).await), platform::ErrorCode::NOT_FOUND);
    assert_eq!(std::fs::read_dir(&covers).map(|d| d.count()).unwrap_or(0), 0);
}

/// A collection or photo deleted by a concurrent request after the ownership check answers NOT_FOUND, not a 500 (Prisma's
/// P2025 in the TypeScript). Simulated by triggers that skip the row, so the write matches nothing.
#[tokio::test]
async fn a_collection_or_photo_deleted_meanwhile_is_not_found() {
    use catalog::creator::{delete_photo, delete_series, update_photo, update_series, UpdatePhotoInput};
    use platform::ErrorCode::NOT_FOUND;
    let ctx = setup().await;
    let s = make_series(&ctx, &["COMMON"], false).await;
    let photo = photos(&ctx, &s).await.remove(0);
    exec(&ctx, r#"CREATE FUNCTION oc_skip() RETURNS trigger AS $$ BEGIN RETURN NULL; END $$ LANGUAGE plpgsql"#).await;
    for table in ["Series", "Photo"] {
        exec(&ctx, &format!(r#"CREATE TRIGGER oc_skip BEFORE UPDATE OR DELETE ON "{table}" FOR EACH ROW EXECUTE FUNCTION oc_skip()"#)).await;
    }
    assert_eq!(code(update_series(&ctx.p, &ctx.creator, &s, Some("Dawns"), None, None).await), NOT_FOUND);
    assert_eq!(code(update_series(&ctx.p, &ctx.creator, &s, None, None, Some(true)).await), NOT_FOUND);
    assert_eq!(code(update_photo(&ctx.p, &ctx.creator, &photo.0, UpdatePhotoInput { title: Some("Late".into()), ..Default::default() }).await), NOT_FOUND);
    assert_eq!(code(delete_photo(&ctx.p, &ctx.creator, &photo.0).await), NOT_FOUND);
    // The photo still has its row here, so its file stays.
    assert!(ctx.storage.path().join(&photo.2).is_file());
    exec(&ctx, r#"DROP TRIGGER oc_skip ON "Photo""#).await;
    assert_eq!(code(delete_series(&ctx.p, &ctx.creator, &s).await), NOT_FOUND);
    // Rolled back: the photos deleted in the same transaction are still there.
    assert_eq!(photos(&ctx, &s).await.len(), 1);
}
