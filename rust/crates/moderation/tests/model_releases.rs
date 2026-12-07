//! # Feature: moderators open model releases (flag `modelReleases`)
//!
//! Only a moderator lists the people depicted in a collection and opens a signed release, with a reason. Every
//! opening is written to `ReleaseAccessLog` and to the moderation journal (`VIEW_MODEL_RELEASE`) before the file is
//! decrypted in memory; the answer is a download nobody may cache or sniff. A missing key, a wrong key or a tampered
//! file all give the same `RELEASE_UNREADABLE`.
//!
//! ## What is tested
//! `GET /api/admin/series/{id}/depicted` and `POST /api/admin/releases/{id}` (src/http.rs) over
//! `catalog::model_releases::{list_depicted_for_moderation, open_release}`.
//!
//! ## How
//! Mirrors the "moderator access to releases" part of `src/server/model-releases.test.ts`: the LIVE demo collection,
//! its creator lists Alice and attaches her release through the catalogue code, then requests go through the router.

mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use catalog::model_releases::{self as mr, DepictedInput};
use common::*;
use platform::{ErrorCode, Platform, Settings};
use serde_json::{json, Value};
use tower::ServiceExt;

/// Bytes 0..=31 in hex.
const KEY_A: &str = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
/// Bytes 32..=63 in hex.
const KEY_B: &str = "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f";
const PDF: &[u8] = b"%PDF-1.7\nsigned release of Alice, a test document\n%%EOF";

struct Env {
    ctx: Ctx,
    storage: tempfile::TempDir,
    release: String,
}

/// The demo collection with Alice listed and her release on file (flag on, key A).
async fn with_release(settings: impl FnOnce(Settings) -> Settings) -> Env {
    let storage = tempfile::tempdir().unwrap();
    let ctx = setup_with(settings(Settings::development().with("MODEL_RELEASE_KEY", KEY_A).with("STORAGE_DIR", storage.path().to_str().unwrap()))).await;
    set(ctx.pool(), r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('modelReleases', true, now())"#).await;
    ctx.p.flags.reset();
    let (series, creator) = (ctx.demo.series_id.clone(), ctx.demo.creator_user_id.clone());
    mr::attest_depicted(&ctx.p, &creator, &series, Some(&[DepictedInput { id: None, alias: "Alice".into(), is_creator: false, adult: true, consent: true }])).await.unwrap();
    let alice: String = scalar(ctx.pool(), r#"SELECT "id" FROM "DepictedPerson""#).await;
    let release = mr::upload_release(&ctx.p, &creator, &series, &alice, PDF.to_vec()).await.unwrap();
    Env { ctx, storage, release }
}

/// A request whose answer is kept as raw bytes (the release is a binary download).
async fn raw(p: &Arc<Platform>, method: &str, uri: &str, token: Option<&str>, body: Option<Value>) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let mut req = Request::builder().method(method).uri(uri).header("host", "localhost:3000");
    if let Some(t) = token {
        req = req.header("cookie", format!("oc_session={t}"));
    }
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let res = app(p).oneshot(req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap()).await.unwrap();
    let (status, headers) = (res.status(), res.headers().clone());
    (status, headers, http_body_util::BodyExt::collect(res.into_body()).await.unwrap().to_bytes().to_vec())
}

/// Signed out 401; a member or the creator 404; nothing journaled.
#[tokio::test]
async fn only_moderators_open_releases() {
    let env = with_release(|s| s).await;
    let (p, ctx) = (&env.ctx.p, &env.ctx);
    let uri = format!("/api/admin/releases/{}", env.release);
    let reason = json!({ "reason": "Checking the consent" });
    assert_eq!(raw(p, "POST", &uri, None, Some(reason.clone())).await.0, StatusCode::UNAUTHORIZED);
    for who in [ctx.fans[0].clone(), ctx.demo.creator_user_id.clone()] {
        let token = ctx.session_for(&who).await;
        assert_eq!(raw(p, "POST", &uri, Some(&token), Some(reason.clone())).await.0, StatusCode::NOT_FOUND);
        assert_eq!(raw(p, "GET", &format!("/api/admin/series/{}/depicted", ctx.demo.series_id), Some(&token), None).await.0, StatusCode::NOT_FOUND);
    }
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ReleaseAccessLog""#).await, 0);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = 'VIEW_MODEL_RELEASE'"#).await, 0);
}

/// A reason is required; then the decrypted file comes back as a no-store, nosniff attachment, journaled twice; the
/// listing counts the opening and never shows key material.
#[tokio::test]
async fn a_moderator_opens_a_release_with_a_reason() {
    let env = with_release(|s| s).await;
    let (p, ctx) = (&env.ctx.p, &env.ctx);
    let token = ctx.session_for(&ctx.admin).await;
    let uri = format!("/api/admin/releases/{}", env.release);
    assert_eq!(raw(p, "POST", &uri, Some(&token), Some(json!({ "reason": "  no " }))).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(raw(p, "POST", &uri, Some(&token), Some(json!({}))).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ReleaseAccessLog""#).await, 0);

    let (status, headers, body) = raw(p, "POST", &uri, Some(&token), Some(json!({ "reason": "Report MINOR on photo 3: checking the consent" }))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, PDF);
    let h = |n: &str| headers.get(n).unwrap().to_str().unwrap().to_string();
    assert_eq!(h("content-type"), "application/pdf");
    assert_eq!(h("content-disposition"), format!("attachment; filename=\"release-{}.pdf\"", env.release));
    assert_eq!(h("x-content-type-options"), "nosniff");
    assert_eq!(h("cache-control"), "no-store");

    let log: Vec<(String, String, String)> = sqlx::query_as(r#"SELECT "releaseId", "adminId", "reason" FROM "ReleaseAccessLog""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(log, vec![(env.release.clone(), ctx.admin.clone(), "Report MINOR on photo 3: checking the consent".into())]);
    let journal: Vec<(Option<String>, String, String, Option<String>)> =
        sqlx::query_as(r#"SELECT "adminId", "targetType", "targetId", "note" FROM "ModerationLog" WHERE "action" = 'VIEW_MODEL_RELEASE'"#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(journal, vec![(Some(ctx.admin.clone()), "release".into(), env.release.clone(), Some("Report MINOR on photo 3: checking the consent".into()))]);
    let label: String = scalar(ctx.pool(), r#"SELECT "targetLabel" FROM "ModerationLog" WHERE "action" = 'VIEW_MODEL_RELEASE'"#).await;
    assert!(label.ends_with(" — Alice"));

    let (status, headers, body) = raw(p, "GET", &format!("/api/admin/series/{}/depicted", ctx.demo.series_id), Some(&token), None).await;
    assert_eq!((status, headers.get("cache-control").unwrap().to_str().unwrap()), (StatusCode::OK, "no-store"));
    let v: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(v["people"][0]["alias"], "Alice");
    assert_eq!(v["people"][0]["releases"][0]["id"], json!(env.release));
    assert_eq!(v["people"][0]["releases"][0]["views"], 1);
    assert!(!String::from_utf8_lossy(&body).contains("wrappedKey"));
}

/// Missing key, wrong key, tampered file, a stored type outside the allow-list: one constant error, and each attempt is still journaled.
#[tokio::test]
async fn unreadable_releases_give_one_error() {
    let env = with_release(|s| s).await;
    let ctx = &env.ctx;
    let storage_key: String = scalar(ctx.pool(), r#"SELECT "storageKey" FROM "ModelRelease""#).await;
    let mut errors = Vec::new();
    for settings in [Settings::development().with("STORAGE_DIR", env.storage.path().to_str().unwrap()), Settings::development().with("STORAGE_DIR", env.storage.path().to_str().unwrap()).with("MODEL_RELEASE_KEY", KEY_B)] {
        let other = Arc::new(Platform::for_tests(ctx.db.pool.clone(), settings));
        errors.push(mr::open_release(&other, &ctx.admin, &env.release, "Checking the release").await.unwrap_err());
    }
    let path = env.storage.path().join(&storage_key);
    let original = std::fs::read(&path).unwrap();
    let mut blob = original.clone();
    let last = blob.len() - 1;
    blob[last] ^= 1;
    std::fs::write(&path, blob).unwrap();
    errors.push(mr::open_release(&ctx.p, &ctx.admin, &env.release, "Checking the release").await.unwrap_err());
    // A stored type outside PDF / JPEG / PNG is never served.
    std::fs::write(&path, &original).unwrap();
    set(ctx.pool(), r#"UPDATE "ModelRelease" SET "mimeType" = 'text/html'"#).await;
    errors.push(mr::open_release(&ctx.p, &ctx.admin, &env.release, "Checking the release").await.unwrap_err());
    for e in &errors {
        assert_eq!((e.code(), e.message()), (Some(ErrorCode::RELEASE_UNREADABLE), "This release can't be read.".to_string()));
    }
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ReleaseAccessLog""#).await, 4);
    assert_eq!(mr::open_release(&ctx.p, &ctx.admin, "nope", "Checking the release").await.unwrap_err().code(), Some(ErrorCode::NOT_FOUND));
}
