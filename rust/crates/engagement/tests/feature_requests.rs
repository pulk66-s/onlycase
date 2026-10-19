//! # Feature: the feature request board
//!
//! A member suggests a feature (title and description trimmed, up to 120 / 5 000 characters, at most 8 files and 50 MB:
//! images re-encoded, zips kept byte for byte, anything else refused and nothing kept). The admins are emailed without
//! the member waiting for it (only the super admin when one is configured). Every member sees the board; images are
//! shown to everyone, zips only downloadable by the author and the admins. The admin moves a request along the steps
//! (turning it down needs a reason, shown to everyone), or deletes it with its files.
//!
//! ## What is tested
//! `feature_requests::*` (src/feature_requests.rs). Port of every test of `src/server/feature-requests.test.ts` (the
//! account-deletion case belongs to the identity service; its building block `feature_request_files_of` is tested here),
//! plus the branches the TS tests don't reach.
//!
//! ## How
//! Files stored in a temporary STORAGE_DIR through the catalogue's storage; emails captured in memory; the notification
//! runs in the background, so the tests wait for it like the TS `flush()`.

mod common;

use std::time::Duration;

use common::{code, png, setup, setup_with, user, zip, Ctx};
use engagement::feature_requests::*;
use platform::{ErrorCode, Settings};

async fn sent(ctx: &Ctx, n: usize) -> Vec<platform::mail_transport::OutgoingMail> {
    for _ in 0..100 {
        let mails = ctx.p.mailer.sent();
        if mails.len() >= n {
            return mails;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    ctx.p.mailer.sent()
}

fn file(name: &str, data: Vec<u8>) -> UploadedFile {
    UploadedFile { name: name.into(), data }
}

/// Stored with its files (path stripped from the name), the admins emailed with the request and its file names.
#[tokio::test]
async fn a_request_is_stored_with_its_files_and_the_admins_are_emailed() {
    let ctx = setup().await;
    let admin = ctx.admin("admin@test.local", "admin").await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    let other = ctx.member("paul@test.local", "paul", false).await;
    let created = create_feature_request(&ctx.p, &member, "Dark mode", "Please add a dark theme.", vec![file("mockup.png", png(40, 30)), file("../../etc/project.zip", zip())]).await.unwrap();
    let mails = sent(&ctx, 1).await;
    assert_eq!(mails.len(), 1);
    assert_eq!((mails[0].to.as_str(), mails[0].subject.as_str()), ("admin@test.local", "New feature request: Dark mode"));
    assert!(mails[0].text.contains("@jeanne") && mails[0].text.contains("- mockup.png") && mails[0].text.contains("- project.zip") && mails[0].text.contains("http://app.test/#features"));

    let board = list_feature_requests(&ctx.p, &user(&ctx, &other).await).await.unwrap();
    let r = &board[0];
    assert_eq!((r.id.as_str(), r.title.as_str(), r.status.as_str(), r.author.as_deref(), r.mine), (created.id.as_str(), "Dark mode", "SUBMITTED", Some("jeanne"), false));
    let (image, archive) = (&r.attachments[0], &r.attachments[1]);
    assert_eq!((image.name.as_str(), image.image, image.url.is_some()), ("mockup.png", true, true));
    assert_eq!((archive.name.as_str(), archive.image, archive.url.as_deref()), ("project.zip", false, None));
    assert!(list_feature_requests(&ctx.p, &user(&ctx, &member).await).await.unwrap()[0].attachments[1].url.is_some());
    assert!(list_feature_requests(&ctx.p, &user(&ctx, &admin).await).await.unwrap()[0].attachments[1].url.is_some());

    // The image is re-encoded (WebP), the zip kept byte for byte; the zip is refused to another member.
    let stored = attachment_for(&ctx.p, &user(&ctx, &other).await, &image.id).await.unwrap();
    let bytes = catalog::storage::read_attachment(&ctx.p, &stored.storage_key).await.unwrap();
    assert_eq!((&bytes[0..4], &bytes[8..12]), (&b"RIFF"[..], &b"WEBP"[..]));
    assert_eq!(code(attachment_for(&ctx.p, &user(&ctx, &other).await, &archive.id).await), ErrorCode::NOT_FOUND);
    let kept = attachment_for(&ctx.p, &user(&ctx, &admin).await, &archive.id).await.unwrap();
    assert_eq!(catalog::storage::read_attachment(&ctx.p, &kept.storage_key).await.unwrap(), zip());
    assert_eq!(code(attachment_for(&ctx.p, &user(&ctx, &admin).await, "nope").await), ErrorCode::NOT_FOUND);
}

/// With SUPER_ADMIN_EMAIL set, only the super admin is emailed (in French when their account doesn't exist yet).
#[tokio::test]
async fn only_the_super_admin_is_emailed_when_one_is_set() {
    let ctx = setup_with(Settings::development().with("SUPER_ADMIN_EMAIL", "boss@test.local")).await;
    ctx.admin("admin@test.local", "admin").await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    create_feature_request(&ctx.p, &member, "Dark mode", "Please.", vec![]).await.unwrap();
    let mails = sent(&ctx, 1).await;
    assert_eq!(mails.iter().map(|m| m.to.as_str()).collect::<Vec<_>>(), vec!["boss@test.local"]);
    assert_eq!(mails[0].subject, "Nouvelle demande de fonctionnalité : Dark mode");
}

/// Without any admin and no super admin, nobody is emailed and the request is still saved.
#[tokio::test]
async fn without_admins_nobody_is_emailed() {
    let ctx = setup().await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    create_feature_request(&ctx.p, &member, "Dark mode", "Please.", vec![]).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(ctx.p.mailer.sent().is_empty());
    assert_eq!(ctx.count("FeatureRequest", "").await, 1);
}

/// Other files, a blank title or description, too long a text, more than 8 files: refused, and nothing is kept.
#[tokio::test]
async fn bad_requests_are_refused_and_nothing_is_kept() {
    let ctx = setup().await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    let bad = create_feature_request(&ctx.p, &member, "Dark mode", "Please.", vec![file("a.png", png(40, 30)), file("evil.exe", b"MZ not an image".to_vec())]).await;
    assert_eq!(code(bad), ErrorCode::INVALID_IMAGE);
    assert_eq!(code(create_feature_request(&ctx.p, &member, " ", "Please.", vec![]).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(create_feature_request(&ctx.p, &member, "Title", " ", vec![]).await), ErrorCode::INVALID_INPUT);
    let err = create_feature_request(&ctx.p, &member, &"t".repeat(121), "Please.", vec![]).await.unwrap_err();
    assert_eq!(err.message(), "At most 120 characters.");
    let err = create_feature_request(&ctx.p, &member, "Title", &"d".repeat(5001), vec![]).await.unwrap_err();
    assert_eq!(err.message(), "At most 5000 characters.");
    let nine = (0..9).map(|_| file("x.zip", zip())).collect();
    let err = create_feature_request(&ctx.p, &member, "Title", "Please.", nine).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::INVALID_INPUT), "At most 8 files.".to_string()));
    assert_eq!(ctx.count("FeatureRequest", "").await, 0);
    assert_eq!(ctx.count("FeatureRequestAttachment", "").await, 0);
    assert_eq!(std::fs::read_dir(ctx.storage.path()).map(|d| d.flatten().filter(|e| e.path().is_file()).count()).unwrap_or(0), 0);
}

/// More than 50 MB in total is refused before anything is stored.
#[tokio::test]
async fn more_than_fifty_megabytes_is_refused() {
    let ctx = setup().await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    let big = vec![file("a.zip", vec![0; 30 * 1024 * 1024]), file("b.zip", vec![0; 21 * 1024 * 1024])];
    let err = create_feature_request(&ctx.p, &member, "Title", "Please.", big).await.unwrap_err();
    assert_eq!(err.message(), "Attachments are too large (50 MB in total).");
}

/// File names lose their path and control characters, are cut at 120 characters, and become "file" when nothing is left.
#[test]
fn file_names_are_cleaned() {
    assert_eq!(clean_name("../../etc/project.zip"), "project.zip");
    assert_eq!(clean_name(r"C:\Users\me\shot.png"), "shot.png");
    assert_eq!(clean_name("a\u{0007}b\u{007f}.zip"), "ab.zip");
    assert_eq!(clean_name(&format!("{}.zip", "n".repeat(200))).len(), 120);
    assert_eq!(clean_name("dir/"), "file");
    assert_eq!(clean_name("   "), "file");
}

/// Moved along the steps with an answer shown to everyone (and when it changed); turning it down needs a reason; an
/// answer over 1 000 characters is refused; an unknown request is not found.
#[tokio::test]
async fn requests_move_along_the_steps() {
    let ctx = setup().await;
    let admin = ctx.admin("admin@test.local", "admin").await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    let other = ctx.member("paul@test.local", "paul", false).await;
    let id = create_feature_request(&ctx.p, &member, "Dark mode", "Please.", vec![]).await.unwrap().id;
    update_feature_request(&ctx.p, &admin, &id, "IN_PROGRESS", Some("Planned for November")).await.unwrap();
    let seen = &list_feature_requests(&ctx.p, &user(&ctx, &other).await).await.unwrap()[0];
    assert_eq!((seen.status.as_str(), seen.response.as_deref(), seen.status_changed_at.is_some()), ("IN_PROGRESS", Some("Planned for November"), true));
    assert_eq!(code(update_feature_request(&ctx.p, &admin, &id, "REJECTED", Some("  ")).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(update_feature_request(&ctx.p, &admin, &id, "ACCEPTED", Some(&"r".repeat(1001))).await), ErrorCode::INVALID_INPUT);
    update_feature_request(&ctx.p, &admin, &id, "REJECTED", Some("Out of scope for the beta")).await.unwrap();
    let mine = &list_feature_requests(&ctx.p, &user(&ctx, &member).await).await.unwrap()[0];
    assert_eq!((mine.status.as_str(), mine.response.as_deref(), mine.mine), ("REJECTED", Some("Out of scope for the beta"), true));
    assert_eq!(code(update_feature_request(&ctx.p, &admin, "nope", "ACCEPTED", None).await), ErrorCode::NOT_FOUND);
    let by: Option<String> = ctx.scalar(&format!(r#"SELECT "statusChangedById" FROM "FeatureRequest" WHERE "id" = '{id}'"#)).await;
    assert_eq!(by.as_deref(), Some(admin.as_str()));
}

/// Keeping the same status only updates the answer: the "changed at / by" stay as they were.
#[tokio::test]
async fn the_same_status_keeps_when_it_changed() {
    let ctx = setup().await;
    let admin = ctx.admin("admin@test.local", "admin").await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    let id = create_feature_request(&ctx.p, &member, "Dark mode", "Please.", vec![]).await.unwrap().id;
    update_feature_request(&ctx.p, &admin, &id, "SUBMITTED", Some("Thanks!")).await.unwrap();
    let (changed, response): (Option<chrono::NaiveDateTime>, Option<String>) =
        sqlx::query_as(r#"SELECT "statusChangedAt", "response" FROM "FeatureRequest" WHERE "id" = $1"#).bind(&id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((changed, response.as_deref()), (None, Some("Thanks!")));
}

/// Deleted with its files; an unknown request is not found; an erased author is shown without a name.
#[tokio::test]
async fn requests_are_deleted_with_their_files() {
    let ctx = setup().await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    let first = create_feature_request(&ctx.p, &member, "Dark mode", "Please.", vec![file("a.zip", zip())]).await.unwrap();
    let key: String = ctx.scalar(r#"SELECT "storageKey" FROM "FeatureRequestAttachment""#).await;
    assert_eq!(feature_request_files_of(&ctx.p, &member).await.unwrap(), vec![key.clone()]);
    delete_feature_request(&ctx.p, &first.id).await.unwrap();
    assert_eq!(code(catalog::storage::read_attachment(&ctx.p, &key).await), ErrorCode::NOT_FOUND);
    assert_eq!(code(delete_feature_request(&ctx.p, &first.id).await), ErrorCode::NOT_FOUND);

    create_feature_request(&ctx.p, &member, "Second", "Please.", vec![]).await.unwrap();
    ctx.exec(&format!(r#"UPDATE "User" SET "deletedAt" = now() WHERE "id" = '{member}'"#)).await;
    let viewer = ctx.member("paul@test.local", "paul", false).await;
    assert_eq!(list_feature_requests(&ctx.p, &user(&ctx, &viewer).await).await.unwrap()[0].author, None);
}

/// The board is newest first.
#[tokio::test]
async fn the_board_is_newest_first() {
    let ctx = setup().await;
    let member = ctx.member("jeanne@test.local", "jeanne", false).await;
    ctx.at(common::iso("2026-10-15T10:00:00Z"));
    create_feature_request(&ctx.p, &member, "Older", "Please.", vec![]).await.unwrap();
    ctx.p.clock.advance(chrono::Duration::seconds(1));
    create_feature_request(&ctx.p, &member, "Newer", "Please.", vec![]).await.unwrap();
    let titles: Vec<String> = list_feature_requests(&ctx.p, &user(&ctx, &member).await).await.unwrap().into_iter().map(|r| r.title).collect();
    assert_eq!(titles, vec!["Newer", "Older"]);
}
