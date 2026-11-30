//! # Feature: moderators decide on photos added to a published collection
//!
//! A photo a creator adds to a live collection waits (`Photo.pendingAt`). The review queue lists them grouped by
//! collection, oldest first (rarity shown by its label, a thumbnail link). Approving lets it enter the draw from now on
//! (`releasedAt`, journaled APPROVE_PHOTO). Refusing needs a reason: the photo and its files are deleted (nobody ever
//! drew it), the reason is shown to the creator in the studio (`#n title: reason` as the collection's review note),
//! journaled REJECT_PHOTO. Each waiting collection counts as one item of the dashboard's review queue.
//!
//! ## What is tested
//! `list_pending_photos`, `approve_photo`, `reject_photo`, `moderation_counts`, `admin_dashboard`
//! (src/moderation.rs, src/admin_dashboard.rs) and `POST /api/admin/photos/{id}`. The draw side (out of the draw until
//! approved, verification from `releasedAt`) is tested in the economy crate, the creator side in the catalog crate.
//!
//! ## How
//! The demo collection (LIVE) with photos switched to pending in SQL — exactly what `addPhoto` writes — and a stored
//! file in a temporary STORAGE_DIR to see it deleted.

mod common;

use axum::http::StatusCode;
use common::{count, scalar, send, set, setup, setup_with};
use moderation::moderation::{approve_photo, list_pending_photos, moderation_counts, reject_photo};
use platform::{ErrorCode, Settings};
use serde_json::json;

async fn make_pending(ctx: &common::Ctx, photo: &str, at: &str) {
    set(ctx.pool(), &format!(r#"UPDATE "Photo" SET "pendingAt" = '{at}'::timestamp WHERE "id" = '{photo}'"#)).await;
}

/// Grouped by collection in order of the oldest waiting photo, each with its number, title, rarity label, date and
/// thumbnail; nothing waiting gives an empty list.
#[tokio::test]
async fn lists_the_waiting_photos_by_collection() {
    let ctx = setup().await;
    assert!(list_pending_photos(&ctx.p, &ctx.admin).await.unwrap().is_empty());
    make_pending(&ctx, &ctx.other_photo, "2026-10-02 10:00:00").await;
    make_pending(&ctx, &ctx.photo, "2026-10-01 10:00:00").await;
    let other = test_support::create_demo_series(ctx.pool(), "_b", None).await;
    let late: String = scalar(ctx.pool(), &format!(r#"SELECT "id" FROM "Photo" WHERE "seriesId" = '{}' AND "rarity" = 'RARE' LIMIT 1"#, other.series_id)).await;
    make_pending(&ctx, &late, "2026-10-03 10:00:00").await;
    let list = list_pending_photos(&ctx.p, &ctx.admin).await.unwrap();
    assert_eq!(list.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), vec![ctx.demo.series_id.as_str(), other.series_id.as_str()]);
    assert_eq!(list[0].photos.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec![ctx.photo.as_str(), ctx.other_photo.as_str()]);
    let v = serde_json::to_value(&list[0]).unwrap();
    assert_eq!((v["title"].clone(), v["creator"].clone(), v["creatorName"].clone()), (json!("Golden Hour"), json!("lunarivera"), json!("[Bot] Luna Rivera")));
    assert_eq!(
        v["photos"][0],
        json!({ "id": ctx.photo, "number": 1, "title": "Morning coffee", "rarity": "Common", "addedAt": "2026-10-01T10:00:00.000Z", "imageUrl": format!("/api/photos/{}/image?size=thumb", ctx.photo), "fullUrl": format!("/api/photos/{}/image", ctx.photo) })
    );
    assert_eq!(list[1].photos[0].rarity, "Rare");
}

/// Approval clears `pendingAt`, sets `releasedAt` to now and journals APPROVE_PHOTO with the note; a photo that is
/// not waiting is NOT_FOUND.
#[tokio::test]
async fn approving_releases_the_photo() {
    let ctx = setup().await;
    assert_eq!(approve_photo(&ctx.p, &ctx.admin, &ctx.photo, None).await.unwrap_err().code(), Some(ErrorCode::NOT_FOUND));
    make_pending(&ctx, &ctx.photo, "2026-10-01 10:00:00").await;
    let fixed = chrono::NaiveDateTime::parse_from_str("2026-10-05 12:00:00", "%Y-%m-%d %H:%M:%S").unwrap();
    ctx.p.clock.set(fixed);
    approve_photo(&ctx.p, &ctx.admin, &ctx.photo, Some(" fine ")).await.unwrap();
    let (pending, released): (Option<chrono::NaiveDateTime>, chrono::NaiveDateTime) =
        sqlx::query_as(r#"SELECT "pendingAt", "releasedAt" FROM "Photo" WHERE "id" = $1"#).bind(&ctx.photo).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((pending, released), (None, fixed));
    let (action, label, note): (String, String, Option<String>) =
        sqlx::query_as(r#"SELECT "action"::text, "targetLabel", "note" FROM "ModerationLog""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((action.as_str(), label.as_str(), note.as_deref()), ("APPROVE_PHOTO", "#1 Morning coffee (Golden Hour)", Some("fine")));
    assert!(list_pending_photos(&ctx.p, &ctx.admin).await.unwrap().is_empty());
}

/// Refusal needs a reason; it deletes the photo and its files, gives the reason to the creator and journals
/// REJECT_PHOTO; a photo that is not waiting is NOT_FOUND.
#[tokio::test]
async fn refusing_deletes_the_photo_and_tells_the_creator_why() {
    let dir = tempfile_dir();
    let ctx = setup_with(Settings::development().with("STORAGE_DIR", dir.to_str().unwrap())).await;
    let key = "photos/0123456789abcdef0123456789abcdef.webp";
    std::fs::create_dir_all(dir.join("photos")).unwrap();
    std::fs::write(dir.join(key), b"img").unwrap();
    set(ctx.pool(), &format!(r#"UPDATE "Photo" SET "storageKey" = '{key}' WHERE "id" = '{}'"#, ctx.other_photo)).await;
    assert_eq!(reject_photo(&ctx.p, &ctx.admin, &ctx.other_photo, Some("Blurry")).await.unwrap_err().code(), Some(ErrorCode::NOT_FOUND));
    make_pending(&ctx, &ctx.other_photo, "2026-10-01 10:00:00").await;
    let blank = reject_photo(&ctx.p, &ctx.admin, &ctx.other_photo, Some("  ")).await.unwrap_err();
    assert_eq!((blank.code(), blank.message()), (Some(ErrorCode::INVALID_INPUT), "Give the creator a reason.".to_string()));
    reject_photo(&ctx.p, &ctx.admin, &ctx.other_photo, Some(" Blurry ")).await.unwrap();
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "Photo" WHERE "id" = '{}'"#, ctx.other_photo)).await, 0);
    assert!(!dir.join(key).exists());
    let note: Option<String> = scalar(ctx.pool(), &format!(r#"SELECT "reviewNote" FROM "Series" WHERE "id" = '{}'"#, ctx.demo.series_id)).await;
    assert_eq!(note.as_deref(), Some("#2 Balcony: Blurry"));
    assert_eq!(ctx.journal().await[0].0, "REJECT_PHOTO");
}

/// The counters and the dashboard's review queue count the waiting photos (one item per collection, its oldest photo
/// giving the age).
#[tokio::test]
async fn the_counters_and_the_dashboard_count_them() {
    let ctx = setup().await;
    make_pending(&ctx, &ctx.photo, "2026-10-01 10:00:00").await;
    make_pending(&ctx, &ctx.other_photo, "2026-10-02 10:00:00").await;
    assert_eq!(moderation_counts(&ctx.p).await.unwrap().pending_photos, 2);
    ctx.p.clock.set(chrono::NaiveDateTime::parse_from_str("2026-10-11 10:00:00", "%Y-%m-%d %H:%M:%S").unwrap());
    let d = serde_json::to_value(moderation::admin_dashboard::admin_dashboard(&ctx.p).await.unwrap()).unwrap();
    assert_eq!((d["queues"]["pendingSeries"].clone(), d["queues"]["pendingSeriesOldestDays"].clone()), (json!(1), json!(10)));
}

/// POST /api/admin/photos/{id}: admins only (404 otherwise); `{ action: "approve" | "reject", note? }`; anything else is
/// INVALID_BODY; a refusal without reason is 400.
#[tokio::test]
async fn deciding_over_http() {
    let ctx = setup().await;
    let (admin, fan) = (ctx.session_for(&ctx.admin).await, ctx.session_for(&ctx.fans[0]).await);
    make_pending(&ctx, &ctx.photo, "2026-10-01 10:00:00").await;
    let uri = format!("/api/admin/photos/{}", ctx.photo);
    assert_eq!(send(&ctx.p, "POST", &uri, Some(&fan), Some(r#"{"action":"approve"}"#)).await.0, StatusCode::NOT_FOUND);
    assert_eq!(send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"action":"maybe"}"#)).await.1["error"]["code"], "INVALID_BODY");
    let (status, body, _) = send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"action":"reject"}"#)).await;
    assert_eq!((status, body["error"]["message"].clone()), (StatusCode::BAD_REQUEST, json!("Give the creator a reason.")));
    assert_eq!(send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"action":"approve","note":null}"#)).await.1, json!({ "ok": true }));
    assert_eq!(send(&ctx.p, "POST", &uri, Some(&admin), Some(r#"{"action":"approve"}"#)).await.0, StatusCode::NOT_FOUND);
}

fn tempfile_dir() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("oc-mod-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
