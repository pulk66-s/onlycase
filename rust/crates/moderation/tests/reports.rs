//! # Feature: members report photos, moderators settle the reports
//!
//! A member can report a photo they own (never their own creation), once, with a reason; `OTHER` needs details.
//! A serious reason (MINOR, NON_CONSENSUAL, ILLEGAL) hides the photo at once, pending review; the others hide it when
//! three open reports agree. The automatic hide is journaled as done by "system". Hidden photos stay counted as owned
//! but their image is no longer served. Moderators see a queue (serious first, then oldest) and settle all the open
//! reports of a photo at once: dismiss (shows an automatically hidden photo again), remove, suspend the collection,
//! or ban the creator.
//!
//! ## What is tested
//! `report_photo`, `list_report_queue`, `moderation_counts`, `decide_on_photo`, `restore_photo` (src/moderation.rs):
//! the tests of `src/server/moderation.test.ts` for these functions, plus every refusal and branch.
//!
//! ## How
//! The fixtures of `common::setup` (three fans owning the first photo); state read back in SQL, journal entries
//! included. The 10-per-hour report limit is checked by pre-filling `RateLimitHit`.

mod common;

use common::{count, own, set, setup};
use moderation::moderation::{decide_on_photo, list_moderation_log, list_report_queue, moderation_counts, report_photo, restore_photo, PhotoDecision};
use platform::ErrorCode;

fn code<T: std::fmt::Debug>(r: platform::Result<T>) -> ErrorCode {
    r.unwrap_err().code().expect("an app error")
}

/// A stranger or the creator get NOT_FOUND; OTHER without details is refused; details are trimmed; a second report of
/// the same photo by the same member is ALREADY_REPORTED.
#[tokio::test]
async fn is_only_possible_for_the_owner_of_a_photo_once_with_a_valid_reason() {
    let ctx = setup().await;
    let p = &ctx.p;
    let stranger = common::member(ctx.pool(), "stranger").await;
    assert_eq!(code(report_photo(p, &stranger, &ctx.photo, "COPYRIGHT", None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(report_photo(p, &ctx.demo.creator_user_id, &ctx.photo, "COPYRIGHT", None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(report_photo(p, &ctx.fans[0], &ctx.photo, "OTHER", None).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(report_photo(p, &ctx.fans[0], &ctx.photo, "OTHER", Some("   ")).await), ErrorCode::INVALID_INPUT);
    report_photo(p, &ctx.fans[0], &ctx.photo, "OTHER", Some("  looks stolen ")).await.unwrap();
    assert_eq!(code(report_photo(p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await), ErrorCode::ALREADY_REPORTED);
    let details: Option<String> = common::scalar(ctx.pool(), r#"SELECT "details" FROM "Report""#).await;
    assert_eq!(details.as_deref(), Some("looks stolen"));
}

/// An unknown reason is refused before anything is read ("Pick a reason.").
#[tokio::test]
async fn refuses_an_unknown_reason() {
    let ctx = setup().await;
    let err = report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "BORING", None).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "Pick a reason.".to_string()));
}

/// Details are cut at 500 characters.
#[tokio::test]
async fn cuts_the_details_at_500_characters() {
    let ctx = setup().await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "OTHER", Some(&"x".repeat(600))).await.unwrap();
    let details: String = common::scalar(ctx.pool(), r#"SELECT "details" FROM "Report""#).await;
    assert_eq!(details.len(), 500);
}

/// COPYRIGHT ×2 leaves the photo visible ({hidden:false}); the 3rd hides it. MINOR hides at once. Both hides are
/// journaled HIDE_PHOTO by "system", with "Automatic: 3 reports" / "Automatic: serious report".
#[tokio::test]
async fn hides_the_photo_at_once_for_a_serious_reason_and_after_several_members_for_the_others() {
    let ctx = setup().await;
    let p = &ctx.p;
    assert!(!report_photo(p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap().hidden);
    assert!(!report_photo(p, &ctx.fans[1], &ctx.photo, "COPYRIGHT", None).await.unwrap().hidden);
    assert!(!ctx.is_hidden(&ctx.photo).await);
    assert!(report_photo(p, &ctx.fans[2], &ctx.photo, "COPYRIGHT", None).await.unwrap().hidden);
    assert!(ctx.is_hidden(&ctx.photo).await);

    own(ctx.pool(), &ctx.fans[0], &ctx.other_photo).await;
    assert!(report_photo(p, &ctx.fans[0], &ctx.other_photo, "MINOR", None).await.unwrap().hidden);
    assert!(ctx.is_hidden(&ctx.other_photo).await);
    let log = list_moderation_log(p).await.unwrap();
    assert_eq!(log.iter().map(|l| (l.action.as_str(), l.by.as_str())).collect::<Vec<_>>(), vec![("HIDE_PHOTO", "system"), ("HIDE_PHOTO", "system")]);
    let mut notes: Vec<_> = log.iter().map(|l| l.note.clone().unwrap()).collect();
    notes.sort();
    assert_eq!(notes, vec!["Automatic: 3 reports", "Automatic: serious report"]);
    assert!(log.iter().any(|l| l.target == "#1 Morning coffee (Golden Hour)"));
}

/// A report on an already hidden photo answers {hidden:true} and journals nothing more.
#[tokio::test]
async fn reporting_an_already_hidden_photo_changes_nothing_more() {
    let ctx = setup().await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "ILLEGAL", None).await.unwrap();
    assert!(report_photo(&ctx.p, &ctx.fans[1], &ctx.photo, "COPYRIGHT", None).await.unwrap().hidden);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog""#).await, 1);
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "Report""#).await, 2);
}

/// A hidden photo stays counted as owned, marked removed, without image nor thumbnail.
#[tokio::test]
async fn keeps_a_hidden_photo_counted_as_owned_but_without_its_image() {
    let ctx = setup().await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "ILLEGAL", None).await.unwrap();
    let coll = economy::Economy::new(ctx.p.clone()).get_collection(&ctx.fans[0], "golden-hour").await.unwrap();
    let ph = coll.photos.iter().find(|ph| ph.id == ctx.photo).unwrap();
    assert_eq!((ph.quantity, ph.removed, ph.image_url.clone(), ph.thumb_url.clone()), (1, true, None, None));
}

/// More than 10 reports in an hour by the same member: RATE_LIMITED (key `report:<user>`).
#[tokio::test]
async fn reports_are_rate_limited_per_member() {
    let ctx = setup().await;
    for _ in 0..10 {
        set(ctx.pool(), &format!(r#"INSERT INTO "RateLimitHit" ("key", "at") VALUES ('report:{}', now())"#, ctx.fans[0])).await;
    }
    assert_eq!(code(report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await), ErrorCode::RATE_LIMITED);
}

/// The open queue lists one entry per photo with its open reports, serious first; counts follow.
#[tokio::test]
async fn lists_reported_photos_with_their_reports_serious_ones_first() {
    let ctx = setup().await;
    let p = &ctx.p;
    report_photo(p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    own(ctx.pool(), &ctx.fans[1], &ctx.other_photo).await;
    report_photo(p, &ctx.fans[1], &ctx.other_photo, "NON_CONSENSUAL", Some("no consent")).await.unwrap();
    let queue = list_report_queue(p, true, &ctx.admin).await.unwrap();
    assert_eq!(queue.iter().map(|q| (q.photo.id.clone(), q.urgent)).collect::<Vec<_>>(), vec![(ctx.other_photo.clone(), true), (ctx.photo.clone(), false)]);
    let r = &queue[0].reports[0];
    assert_eq!((r.reason.as_str(), r.reporter.as_str(), r.details.as_deref()), ("NON_CONSENSUAL", "fan1", Some("no consent")));
    let counts = moderation_counts(p).await.unwrap();
    assert_eq!((counts.open_photos, counts.hidden_photos), (2, 1));
}

/// Without urgency, the queue goes oldest last report first; each entry carries its photo, collection and creator.
#[tokio::test]
async fn non_urgent_entries_come_oldest_first_with_their_context() {
    let ctx = setup().await;
    let p = &ctx.p;
    own(ctx.pool(), &ctx.fans[1], &ctx.other_photo).await;
    p.clock.set(test_support::now() - chrono::Duration::hours(2));
    report_photo(p, &ctx.fans[1], &ctx.other_photo, "COPYRIGHT", None).await.unwrap();
    p.clock.set(test_support::now() - chrono::Duration::hours(1));
    report_photo(p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    let queue = list_report_queue(p, true, &ctx.admin).await.unwrap();
    assert_eq!(queue.iter().map(|q| q.photo.id.clone()).collect::<Vec<_>>(), vec![ctx.other_photo.clone(), ctx.photo.clone()]);
    let q = &queue[1];
    assert_eq!(q.photo.image_url, format!("/api/photos/{}/image", ctx.photo));
    assert_eq!((q.series.slug.as_str(), q.series.status.as_str()), ("golden-hour", "LIVE"));
    assert_eq!((q.creator.handle.as_str(), q.creator.display_name.as_str(), q.creator.banned), ("lunarivera", "[Bot] Luna Rivera", false));
    assert_eq!(q.creator.user_id, ctx.demo.creator_user_id);
    assert!(q.last_report_at.ends_with('Z'));
}

/// Dismissing restores an automatically hidden photo (RESTORE_PHOTO + DISMISS_REPORTS), closes the reports as
/// DISMISSED, moves the photo to the done view; a second decision is NOT_FOUND ("already handled").
#[tokio::test]
async fn dismissing_restores_an_automatically_hidden_photo_and_closes_the_reports() {
    let ctx = setup().await;
    let p = &ctx.p;
    report_photo(p, &ctx.fans[0], &ctx.photo, "MINOR", None).await.unwrap();
    assert!(ctx.is_hidden(&ctx.photo).await);
    decide_on_photo(p, &ctx.admin, &ctx.photo, PhotoDecision::Dismiss, Some("false alarm"), Some("f")).await.unwrap();
    assert!(!ctx.is_hidden(&ctx.photo).await);
    let (status, resolver): (String, Option<String>) = sqlx::query_as(r#"SELECT "status"::text, "resolvedById" FROM "Report""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((status.as_str(), resolver.as_deref()), ("DISMISSED", Some(ctx.admin.as_str())));
    assert!(list_report_queue(p, true, &ctx.admin).await.unwrap().is_empty());
    assert_eq!(list_report_queue(p, false, &ctx.admin).await.unwrap()[0].photo.id, ctx.photo);
    let err = decide_on_photo(p, &ctx.admin, &ctx.photo, PhotoDecision::Dismiss, None, Some("f")).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::NOT_FOUND), "These reports were already handled.".to_string()));
    let actions: Vec<String> = ctx.journal().await.into_iter().map(|(a, _)| a).collect();
    assert!(actions.contains(&"RESTORE_PHOTO".to_string()) && actions.contains(&"DISMISS_REPORTS".to_string()));
}

/// Dismissing reports of a visible photo journals only DISMISS_REPORTS (nothing to restore).
#[tokio::test]
async fn dismissing_a_visible_photo_only_closes_the_reports() {
    let ctx = setup().await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    decide_on_photo(&ctx.p, &ctx.admin, &ctx.photo, PhotoDecision::Dismiss, None, Some("f")).await.unwrap();
    assert_eq!(ctx.journal().await, vec![("DISMISS_REPORTS".to_string(), "admin".to_string())]);
}

/// Remove: hidden, reports ACTIONED, HIDE_PHOTO journaled with the note; restoring shows it again, a second restore is
/// NOT_FOUND.
#[tokio::test]
async fn removes_a_photo_then_restores_it() {
    let ctx = setup().await;
    let p = &ctx.p;
    report_photo(p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    decide_on_photo(p, &ctx.admin, &ctx.photo, PhotoDecision::Remove, Some(" stolen "), Some("f")).await.unwrap();
    assert!(ctx.is_hidden(&ctx.photo).await);
    assert_eq!(common::scalar::<String>(ctx.pool(), r#"SELECT "status"::text FROM "Report""#).await, "ACTIONED");
    let note: Option<String> = common::scalar(ctx.pool(), r#"SELECT "note" FROM "ModerationLog" WHERE "action" = 'HIDE_PHOTO'"#).await;
    assert_eq!(note.as_deref(), Some("stolen"));
    restore_photo(p, &ctx.admin, &ctx.photo, Some("reviewed with the creator")).await.unwrap();
    assert!(!ctx.is_hidden(&ctx.photo).await);
    assert_eq!(code(restore_photo(p, &ctx.admin, &ctx.photo, None).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(restore_photo(p, &ctx.admin, "unknown", None).await), ErrorCode::NOT_FOUND);
}

/// Suspend series: the collection is SUSPENDED (journaled), and can be restored to LIVE.
#[tokio::test]
async fn suspends_the_collection_taking_it_off_sale_and_restores_it() {
    let ctx = setup().await;
    let p = &ctx.p;
    report_photo(p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    decide_on_photo(p, &ctx.admin, &ctx.photo, PhotoDecision::SuspendSeries, None, Some("f")).await.unwrap();
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    moderation::moderation::restore_series(p, &ctx.admin, &ctx.demo.series_id, None).await.unwrap();
    assert_eq!(ctx.series_status().await, "LIVE");
}

/// Deciding on an unknown photo, or on a photo without open reports, is NOT_FOUND and changes nothing.
#[tokio::test]
async fn deciding_without_open_reports_is_not_found_and_changes_nothing() {
    let ctx = setup().await;
    assert_eq!(code(decide_on_photo(&ctx.p, &ctx.admin, "unknown", PhotoDecision::Remove, None, Some("f")).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(decide_on_photo(&ctx.p, &ctx.admin, &ctx.photo, PhotoDecision::Remove, None, Some("f")).await), ErrorCode::NOT_FOUND);
    assert!(!ctx.is_hidden(&ctx.photo).await);
    assert!(ctx.journal().await.is_empty());
}

/// A decision is all or nothing: suspending a draft collection fails, so the reports stay open and the photo visible.
#[tokio::test]
async fn a_failing_decision_rolls_everything_back() {
    let ctx = setup().await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", None).await.unwrap();
    set(ctx.pool(), r#"UPDATE "Series" SET "status" = 'DRAFT'"#).await;
    assert_eq!(code(decide_on_photo(&ctx.p, &ctx.admin, &ctx.photo, PhotoDecision::SuspendSeries, None, Some("f")).await), ErrorCode::INVALID_INPUT);
    assert_eq!(common::scalar::<String>(ctx.pool(), r#"SELECT "status"::text FROM "Report""#).await, "OPEN");
    assert!(!ctx.is_hidden(&ctx.photo).await);
    assert!(ctx.journal().await.is_empty());
}

async fn wait_mails(ctx: &common::Ctx, n: usize) -> Vec<platform::mail_transport::OutgoingMail> {
    for _ in 0..300 {
        if ctx.p.mailer.sent().len() >= n {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    ctx.p.mailer.sent()
}

/// Each report emails the moderators in the background (PHOTO_REPORTED, link to the reports tab): the subject says
/// "urgent" for a serious reason, the text names the reporter, the photo and collection, the reason's label, the
/// details, and says when the photo was hidden.
#[tokio::test]
async fn a_report_emails_the_moderators() {
    let ctx = setup().await;
    report_photo(&ctx.p, &ctx.fans[0], &ctx.photo, "COPYRIGHT", Some(" Mine ")).await.unwrap();
    let sent = wait_mails(&ctx, 1).await;
    assert_eq!((sent.len(), sent[0].to.as_str(), sent[0].subject.as_str()), (1, "admin@test.local", "Photo reported: Morning coffee"));
    assert_eq!(
        sent[0].text,
        "@fan0 reported photo #1 \"Morning coffee\" (Golden Hour).\nReason: Stolen or copyrighted image\n« Mine »\n\nReview it in the moderation panel:\nhttp://localhost:3000/#admin=reports"
    );
    ctx.p.mailer.clear();
    report_photo(&ctx.p, &ctx.fans[1], &ctx.photo, "MINOR", None).await.unwrap();
    let sent = wait_mails(&ctx, 1).await;
    assert_eq!(sent[0].subject, "Urgent photo report: Morning coffee");
    assert!(sent[0].text.contains("Reason: A person who looks under 18\nThe photo is hidden until you review it."), "{}", sent[0].text);
    // The log rows are written right after the deliveries.
    let mut kind = None;
    for _ in 0..300 {
        kind = sqlx::query_scalar::<_, String>(r#"SELECT "kind" FROM "EmailLog" LIMIT 1"#).fetch_optional(ctx.pool()).await.unwrap();
        if kind.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let kind = kind.unwrap();
    assert_eq!(kind, "PHOTO_REPORTED");
}

/// The reason labels of the alert email (`PHOTO_REASON_LABEL`).
#[test]
fn reason_labels() {
    use moderation::moderation::photo_reason_label;
    assert_eq!(
        ["MINOR", "NON_CONSENSUAL", "ILLEGAL", "COPYRIGHT", "OTHER"].map(photo_reason_label),
        ["A person who looks under 18", "Shared without the person's consent", "Illegal content", "Stolen or copyrighted image", "Something else"]
    );
}
