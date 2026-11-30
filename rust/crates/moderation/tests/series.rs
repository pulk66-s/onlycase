//! # Feature: taking collections down, and reviewing them before publication
//!
//! A moderator can suspend a public collection (never a draft; an already suspended one is left as is) and restore
//! it, unless its creator is banned. Collections submitted by creators wait IN_REVIEW: the review queue lists them
//! oldest first with their cases and photos; approving puts them on sale (and clears the previous review note),
//! rejecting sends them back to draft with a mandatory reason shown to the creator. Every change is journaled.
//!
//! ## What is tested
//! `suspend_series`, `suspend_series_tx`, `restore_series`, `list_pending_series`, `approve_series`, `reject_series`
//! (src/moderation.rs).
//!
//! ## How
//! The demo collection moved between statuses in SQL; journal and series rows read back.

mod common;

use common::{scalar, set, setup};
use moderation::moderation::{approve_series, list_pending_series, reject_series, restore_series, suspend_series};
use platform::ErrorCode;

fn code<T: std::fmt::Debug>(r: platform::Result<T>) -> ErrorCode {
    r.unwrap_err().code().expect("an app error")
}

/// Suspending a LIVE collection journals SUSPEND_SERIES with its title; suspending it again changes nothing.
#[tokio::test]
async fn suspends_once_and_journals_it() {
    let ctx = setup().await;
    suspend_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, Some("checking rights")).await.unwrap();
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    suspend_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, None).await.unwrap();
    let rows: Vec<(String, String, Option<String>)> =
        sqlx::query_as(r#"SELECT "action"::text, "targetLabel", "note" FROM "ModerationLog""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(rows, vec![("SUSPEND_SERIES".into(), "Golden Hour".into(), Some("checking rights".into()))]);
}

/// A draft has nothing to suspend (INVALID_INPUT); an unknown collection is NOT_FOUND. An archived one can be suspended.
#[tokio::test]
async fn refuses_a_draft_and_an_unknown_collection() {
    let ctx = setup().await;
    assert_eq!(code(suspend_series(&ctx.p, &ctx.admin, "unknown", None).await), ErrorCode::NOT_FOUND);
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'DRAFT'"#).await;
    let err = suspend_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, None).await.unwrap_err();
    assert_eq!(err.message(), "A draft is not public: there is nothing to suspend.");
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'ARCHIVED'"#).await;
    suspend_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, None).await.unwrap();
    assert_eq!(ctx.series_status().await, "SUSPENDED");
}

/// Only a SUSPENDED collection can be restored (NOT_FOUND otherwise), and not while its creator is banned.
#[tokio::test]
async fn restores_only_a_suspended_collection_of_a_creator_in_good_standing() {
    let ctx = setup().await;
    assert_eq!(code(restore_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(restore_series(&ctx.p, &ctx.admin, "unknown", None).await), ErrorCode::NOT_FOUND);
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'SUSPENDED'"#).await;
    set(ctx.pool(), &format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, ctx.demo.creator_user_id)).await;
    let err = restore_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, None).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "The creator is banned: lift the ban first.".to_string()));
    set(ctx.pool(), r#"UPDATE "User" SET "bannedAt" = NULL"#).await;
    restore_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, Some("ok now")).await.unwrap();
    assert_eq!(ctx.series_status().await, "LIVE");
    assert_eq!(ctx.journal().await, vec![("RESTORE_SERIES".to_string(), "admin".to_string())]);
}

/// The review queue lists IN_REVIEW collections only, with submission date (rightsAttestedAt), creator, KYC state,
/// cases and photos (by number, with thumbnail URLs).
#[tokio::test]
async fn lists_the_collections_waiting_for_review() {
    let ctx = setup().await;
    assert!(list_pending_series(&ctx.p, &ctx.admin).await.unwrap().is_empty());
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'IN_REVIEW', "description" = 'Sunsets', "rightsAttestedAt" = '2026-10-01T10:00:00'"#).await;
    let pending = list_pending_series(&ctx.p, &ctx.admin).await.unwrap();
    assert_eq!(pending.len(), 1);
    let s = &pending[0];
    assert_eq!((s.title.as_str(), s.description.as_deref(), s.creator.as_str(), s.creator_name.as_str(), s.kyc_verified), ("Golden Hour", Some("Sunsets"), "lunarivera", "[Bot] Luna Rivera", true));
    assert_eq!(platform::time::iso::format(&s.submitted_at.unwrap()), "2026-10-01T10:00:00.000Z");
    assert_eq!(s.cases.iter().map(|c| (c.name.as_str(), c.price_cents)).collect::<Vec<_>>(), vec![("Case Golden Hour", 299)]);
    assert_eq!(s.photos.len(), 19);
    assert_eq!(s.photos.iter().map(|p| p.number).collect::<Vec<_>>()[..3], [1, 2, 3]);
    assert!(s.photos.last().unwrap().is_bonus);
    assert_eq!(s.photos[0].image_url, format!("/api/photos/{}/image?size=thumb", s.photos[0].id));
    let json = serde_json::to_value(s).unwrap();
    assert!(json.get("submittedAt").is_some() && json.get("creatorName").is_some() && json.get("kycVerified").is_some());
}

/// Approving goes LIVE and clears the review note; it needs IN_REVIEW (NOT_FOUND otherwise) and a creator who is not
/// banned ("The creator is banned.").
#[tokio::test]
async fn approving_puts_the_collection_on_sale() {
    let ctx = setup().await;
    assert_eq!(code(approve_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, None).await), ErrorCode::NOT_FOUND);
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'IN_REVIEW', "reviewNote" = 'old'"#).await;
    set(ctx.pool(), &format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, ctx.demo.creator_user_id)).await;
    assert_eq!(approve_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, None).await.unwrap_err().message(), "The creator is banned.");
    set(ctx.pool(), r#"UPDATE "User" SET "bannedAt" = NULL"#).await;
    approve_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, Some("nice")).await.unwrap();
    let (status, note): (String, Option<String>) = sqlx::query_as(r#"SELECT "status"::text, "reviewNote" FROM "Series""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((status.as_str(), note), ("LIVE", None));
    assert_eq!(ctx.journal().await, vec![("APPROVE_SERIES".to_string(), "admin".to_string())]);
}

/// Rejecting needs a reason (trimmed, cut at 300), checked before anything else; the collection goes back to DRAFT
/// with that reason as review note, journaled with it.
#[tokio::test]
async fn rejecting_sends_back_to_draft_with_a_reason() {
    let ctx = setup().await;
    for blank in [None, Some("   ")] {
        let err = reject_series(&ctx.p, &ctx.admin, "unknown", blank).await.unwrap_err();
        assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "Give the creator a reason.".to_string()));
    }
    assert_eq!(code(reject_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, Some("blurry")).await), ErrorCode::NOT_FOUND);
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'IN_REVIEW'"#).await;
    let long = format!("  {}  ", "r".repeat(400));
    reject_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, Some(&long)).await.unwrap();
    let (status, note): (String, String) = sqlx::query_as(r#"SELECT "status"::text, "reviewNote" FROM "Series""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((status.as_str(), note.len()), ("DRAFT", 300));
    let journaled: String = scalar(ctx.pool(), r#"SELECT "note" FROM "ModerationLog" WHERE "action" = 'REJECT_SERIES'"#).await;
    assert_eq!(journaled, note);
}
