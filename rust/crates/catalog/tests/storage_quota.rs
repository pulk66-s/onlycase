//! # Feature: the storage quota (flag `storageQuota`, `src/server/storage-quota.test.ts`)
//!
//! Per account, while the flag is on: bytes stored in any 24 hours, bytes stored in all (photos, videos, covers, model
//! releases, feature-request attachments) and draft collections at once. Over a limit: 409 `STORAGE_QUOTA_REACHED`, a
//! message saying which limit, the use and when it frees up (in the member's language), and nothing stored. Flag off:
//! every upload answers as before and nothing is counted. Moderators are exempt.
//!
//! The moderators are emailed (link to the Accounts tab, in their language) when a member's files reach 80 % of the total
//! limit and when a limit refuses something, at most once per member and limit in any 24 hours.
//!
//! ## How
//! Real requests through the router (`common::send`), the limits lowered with `STORAGE_QUOTA_*`, uploads already counted
//! and stored bytes inserted in SQL (an attachment row stands for stored bytes, without a file). The quota emails leave
//! without the answer waiting for them: the tests wait for them in the captured emails and the email log.

mod common;

use axum::http::StatusCode;
use catalog::storage_quota::{alert_moderators, format_utc, stored_bytes, MB};
use chrono::NaiveDateTime;
use common::*;
use platform::vars;
use serde_json::{json, Value};
use std::time::Duration;

async fn quota_ctx(vars: &[(&str, &str)]) -> Ctx {
    let vars: Vec<(String, String)> = vars.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    setup_with(move |mut s| {
        for (k, v) in &vars {
            s = s.with(k, v);
        }
        s
    })
    .await
}

async fn new_series(ctx: &Ctx, cookie: &str) -> Reply {
    json_req(ctx, "POST", "/api/creator/series", Some(cookie), json!({ "title": "Via API" })).await
}

async fn upload(ctx: &Ctx, cookie: &str, series: &str, what: &str, n: u32) -> Reply {
    let (ct, body) = multipart(&[("file", Some("a.png"), &png(n))]);
    send(ctx, "POST", &format!("/api/creator/series/{series}/{what}"), Some(cookie), Some(&ct), body, &[]).await
}

/// Uploads already counted: `(bytes, hours ago)`.
async fn counted(ctx: &Ctx, user: &str, rows: &[(i64, i64)]) {
    for (i, (bytes, hours)) in rows.iter().enumerate() {
        sqlx::query(r#"INSERT INTO "StorageUpload" ("id", "userId", "kind", "bytes", "createdAt") VALUES ($1, $2, 'photo', $3, $4)"#)
            .bind(format!("u{i}"))
            .bind(user)
            .bind(*bytes as i32)
            .bind(test_support::now() - chrono::Duration::hours(*hours))
            .execute(&ctx.p.pool)
            .await
            .unwrap();
    }
}

/// Stored bytes the member already holds, without a file: one feature-request attachment of this size.
async fn holding(ctx: &Ctx, user: &str, bytes: i64) {
    exec(ctx, &format!(r#"INSERT INTO "FeatureRequest" ("id", "userId", "title", "description") VALUES ('fr-{bytes}', '{user}', 't', 'd')"#)).await;
    exec(ctx, &format!(r#"INSERT INTO "FeatureRequestAttachment" ("id", "requestId", "name", "storageKey", "size") VALUES ('a-{bytes}', 'fr-{bytes}', 'a.zip', 'attachments/x.zip', {bytes})"#)).await;
}

async fn oldest_counted(ctx: &Ctx) -> NaiveDateTime {
    sqlx::query_scalar(r#"SELECT min("createdAt") FROM "StorageUpload""#).fetch_one(&ctx.p.pool).await.unwrap()
}

fn files(ctx: &Ctx, dir: &str) -> usize {
    std::fs::read_dir(ctx.storage.path().join(dir)).map(|d| d.count()).unwrap_or(0)
}

fn message(r: &Reply) -> Value {
    r.json()["error"]["message"].clone()
}

/// Flag off: photo, cover and new collection go through past every limit, with the usual answers, and nothing is counted.
#[tokio::test]
async fn flag_off_uploads_behave_as_before() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_DAILY_MB", "1"), ("STORAGE_QUOTA_TOTAL_MB", "1"), ("STORAGE_QUOTA_DRAFTS", "1")]).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    counted(&ctx, &ctx.creator, &[(5 * MB, 1)]).await;
    holding(&ctx, &ctx.creator, 5 * MB).await;
    let r = new_series(&ctx, &cookie).await;
    assert_eq!(r.status, StatusCode::OK);
    let s = r.json()["id"].as_str().unwrap().to_string();
    let r = new_series(&ctx, &cookie).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json().as_object().unwrap().keys().collect::<Vec<_>>(), ["id", "slug"]);
    let r = upload(&ctx, &cookie, &s, "photos", 1).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.json().as_object().unwrap().keys().collect::<Vec<_>>(), ["id", "number"]);
    let r = upload(&ctx, &cookie, &s, "cover", 2).await;
    assert_eq!((r.status, r.json()), (StatusCode::OK, json!({ "ok": true })));
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "StorageUpload""#).await, 1);
}

/// Flag on: each stored file is counted once with its size on disk; rows older than 24 hours are forgotten; the stored
/// total adds the files on disk and the existing columns.
#[tokio::test]
async fn each_file_is_counted_with_its_size_on_disk() {
    let ctx = setup().await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let s = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    counted(&ctx, &ctx.creator, &[(123, 30)]).await;
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 1).await.status, StatusCode::OK);
    assert_eq!(upload(&ctx, &cookie, &s, "cover", 2).await.status, StatusCode::OK);
    let key = scalar_str(&ctx, r#"SELECT "storageKey" FROM "Photo""#).await;
    let size = std::fs::metadata(ctx.storage.path().join(&key)).unwrap().len() as i64;
    assert_eq!(scalar_i64(&ctx, r#"SELECT "bytes"::bigint FROM "StorageUpload" WHERE "kind" = 'photo'"#).await, size);
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "StorageUpload""#).await, 2);
    holding(&ctx, &ctx.creator, 1000).await;
    let sum = scalar_i64(&ctx, r#"SELECT sum("bytes")::bigint FROM "StorageUpload""#).await;
    assert_eq!(stored_bytes(&ctx.p, &ctx.creator).await.unwrap(), sum + 1000);
}

/// Daily: no room left is refused before the file is processed, in French, with the use and when the file fits.
#[tokio::test]
async fn daily_limit_with_no_room_left() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_DAILY_MB", "1")]).await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let s = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    counted(&ctx, &ctx.creator, &[(MB * 3 / 4, 20), (MB / 4, 2)]).await;
    let frees = format_utc(oldest_counted(&ctx).await + chrono::Duration::hours(24));
    let r = upload(&ctx, &format!("{cookie}; oc_locale=fr"), &s, "photos", 1).await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, json!("STORAGE_QUOTA_REACHED")));
    assert_eq!(message(&r), json!(format!("Limite d'envoi quotidienne atteinte : tu as envoyé 1 Mo sur tes 1 Mo des dernières 24 heures. Ce fichier passera à partir du {frees}.")));
    assert_eq!(files(&ctx, "photos"), 0);
}

/// Daily: a stored file that doesn't fit in what is left is deleted; uploads older than 24 hours don't count.
#[tokio::test]
async fn daily_limit_once_the_file_is_stored() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_DAILY_MB", "1")]).await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let s = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    counted(&ctx, &ctx.creator, &[(MB - 30, 3), (20, 1)]).await;
    let frees = format_utc(oldest_counted(&ctx).await + chrono::Duration::hours(24));
    let r = upload(&ctx, &cookie, &s, "photos", 1).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(message(&r), json!(format!("Daily upload limit reached: you have uploaded 1 MB of your 1 MB in the last 24 hours. This file will fit from {frees}.")));
    assert_eq!(files(&ctx, "photos"), 0);
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "Photo""#).await, 0);

    exec(&ctx, r#"UPDATE "StorageUpload" SET "createdAt" = "createdAt" - interval '1 day'"#).await;
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 1).await.status, StatusCode::OK);
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "StorageUpload""#).await, 1);
}

/// Total: over the limit, photos and covers are refused (French and English messages), nothing stored; a file that would
/// cross it is deleted once stored.
#[tokio::test]
async fn total_limit() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_TOTAL_MB", "1")]).await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let s = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    holding(&ctx, &ctx.creator, MB - 10).await;
    let r = upload(&ctx, &cookie, &s, "photos", 1).await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, json!("STORAGE_QUOTA_REACHED")));
    assert_eq!(files(&ctx, "photos"), 0);
    holding(&ctx, &ctx.creator, 10).await;
    let r = upload(&ctx, &format!("{cookie}; oc_locale=fr"), &s, "photos", 1).await;
    assert_eq!(message(&r), json!("Limite de stockage atteinte : tes fichiers occupent 1 Mo sur tes 1 Mo. Supprime des photos, des vidéos ou des collections en brouillon pour faire de la place."));
    let r = upload(&ctx, &cookie, &s, "cover", 2).await;
    assert_eq!(r.status, StatusCode::CONFLICT);
    assert_eq!(message(&r), json!("Storage limit reached: your files take up 1 MB of your 1 MB. Delete photos, videos or draft collections to make room."));
    assert_eq!((files(&ctx, "photos"), files(&ctx, "covers")), (0, 0));
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "StorageUpload""#).await, 0);
}

/// Drafts: at most `STORAGE_QUOTA_DRAFTS` at once (10 by default); a collection that leaves draft frees a place.
#[tokio::test]
async fn draft_limit() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_DRAFTS", "2")]).await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let first = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    assert_eq!(new_series(&ctx, &cookie).await.status, StatusCode::OK);
    let r = json_req(&ctx, "POST", "/api/creator/series", Some(&format!("{cookie}; oc_locale=fr")), json!({ "title": "Third" })).await;
    assert_eq!((r.status, r.code()), (StatusCode::CONFLICT, json!("STORAGE_QUOTA_REACHED")));
    assert_eq!(message(&r), json!("Limite de brouillons atteinte : tu as déjà 2 collections en brouillon (maximum 2). Soumets ou supprime un brouillon pour en créer un nouveau."));
    exec(&ctx, &format!(r#"UPDATE "Series" SET "status" = 'LIVE' WHERE "id" = '{first}'"#)).await;
    assert_eq!(new_series(&ctx, &cookie).await.status, StatusCode::OK);

    let ctx = setup().await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    for _ in 0..10 {
        assert_eq!(new_series(&ctx, &cookie).await.status, StatusCode::OK);
    }
    let r = new_series(&ctx, &cookie).await;
    assert_eq!(message(&r), json!("Draft limit reached: you already have 10 draft collections (maximum 10). Submit or delete a draft to create a new one."));
}

/// Moderators are exempt from every limit and not counted; with `SUPER_ADMIN_EMAIL` set, only that account moderates.
#[tokio::test]
async fn moderators_are_exempt() {
    for (super_admin, exempt) in [(None, true), (Some("someone@else.local"), false), (Some("c@test.local"), true)] {
        let mut vars = vec![("STORAGE_QUOTA_DAILY_MB", "1"), ("STORAGE_QUOTA_TOTAL_MB", "1"), ("STORAGE_QUOTA_DRAFTS", "1")];
        if let Some(e) = super_admin {
            vars.push(("SUPER_ADMIN_EMAIL", e));
        }
        let ctx = quota_ctx(&vars).await;
        set_flag(&ctx, "storageQuota", true).await;
        exec(&ctx, &format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, ctx.creator)).await;
        let cookie = cookie_for(&ctx, &ctx.creator).await;
        let r = new_series(&ctx, &cookie).await;
        assert_eq!(r.status, StatusCode::OK, "{super_admin:?}");
        let s = r.json()["id"].as_str().unwrap().to_string();
        counted(&ctx, &ctx.creator, &[(5 * MB, 1)]).await;
        holding(&ctx, &ctx.creator, 5 * MB).await;
        let expected = if exempt { StatusCode::OK } else { StatusCode::CONFLICT };
        assert_eq!(upload(&ctx, &cookie, &s, "photos", 1).await.status, expected, "{super_admin:?}");
        assert_eq!(new_series(&ctx, &cookie).await.status, expected, "{super_admin:?}");
        assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "StorageUpload""#).await, 1);
    }
}

/// Model releases count (their encrypted size); over the total, a release is refused and leaves no encrypted file.
#[tokio::test]
async fn model_releases_count() {
    const KEY_A: &str = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
    const PDF: &[u8] = b"%PDF-1.7\nsigned release, a test document\n%%EOF";
    let ctx = quota_ctx(&[("MODEL_RELEASE_KEY", KEY_A), ("STORAGE_QUOTA_TOTAL_MB", "1")]).await;
    set_flag(&ctx, "storageQuota", true).await;
    set_flag(&ctx, "modelReleases", true).await;
    let (s, _) = catalog::creator::create_series(&ctx.p, &ctx.creator, "Sunsets", None).await.unwrap();
    exec(&ctx, &format!(r#"INSERT INTO "DepictedPerson" ("id", "seriesId", "alias", "adultAttested", "consentAttested", "attestedAt", "attestationVersion") VALUES ('alice', '{s}', 'Alice', true, true, now(), 'v')"#)).await;
    catalog::model_releases::upload_release(&ctx.p, &ctx.creator, &s, "alice", PDF.to_vec()).await.unwrap();
    assert_eq!(scalar_str(&ctx, r#"SELECT "kind" FROM "StorageUpload""#).await, "release");
    assert_eq!(stored_bytes(&ctx.p, &ctx.creator).await.unwrap(), PDF.len() as i64);
    holding(&ctx, &ctx.creator, MB).await;
    let refused = catalog::model_releases::upload_release(&ctx.p, &ctx.creator, &s, "alice", PDF.to_vec()).await;
    assert_eq!(code(refused), platform::ErrorCode::STORAGE_QUOTA_REACHED);
    assert_eq!(files(&ctx, "releases"), 1);
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "ModelRelease""#).await, 1);
}

/// The moderator who gets the quota emails (no `SUPER_ADMIN_EMAIL`: every admin), in `locale`.
async fn moderator(ctx: &Ctx, locale: &str) -> String {
    let id = new_user(&ctx.p, "a@test.local", "admin").await;
    exec(ctx, &format!(r#"UPDATE "User" SET "role" = 'ADMIN', "locale" = '{locale}' WHERE "id" = '{id}'"#)).await;
    id
}

/// The quota emails sent so far: `(to, kind, subject, text)`, oldest first.
async fn alerts(ctx: &Ctx) -> Vec<(String, String, String, String)> {
    let logged: Vec<(String, String)> = sqlx::query_as(r#"SELECT "subject", "kind" FROM "EmailLog" WHERE "kind" LIKE 'STORAGE_QUOTA%' ORDER BY "createdAt", "id""#).fetch_all(&ctx.p.pool).await.unwrap();
    ctx.p
        .mailer
        .sent()
        .into_iter()
        .filter_map(|m| logged.iter().find(|(subject, _)| *subject == m.subject).map(|(_, kind)| (m.to, kind.clone(), m.subject, m.text)))
        .collect()
}

/// Waits (up to 3 s) until `n` quota emails were sent and logged.
async fn alerted(ctx: &Ctx, n: usize) -> Vec<(String, String, String, String)> {
    for _ in 0..300 {
        let sent = alerts(ctx).await;
        if sent.len() >= n {
            assert_eq!(sent.len(), n);
            return sent;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("expected {n} quota emails, got {:?}", alerts(ctx).await);
}

/// Lets an email that should not go have the time to go, then checks it didn't.
async fn quiet(ctx: &Ctx, n: usize) {
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(alerts(ctx).await.len(), n);
}

/// Total: a refusal emails the moderator which limit and the use, and links to the Accounts tab.
#[tokio::test]
async fn total_refusal_emails_the_moderator() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_TOTAL_MB", "1")]).await;
    moderator(&ctx, "en").await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let s = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    holding(&ctx, &ctx.creator, MB).await;
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 1).await.status, StatusCode::CONFLICT);
    let sent = alerted(&ctx, 1).await;
    assert_eq!((sent[0].0.as_str(), sent[0].1.as_str(), sent[0].2.as_str()), ("a@test.local", "STORAGE_QUOTA_REACHED", "@lea reached the storage limit"));
    assert_eq!(
        sent[0].3,
        [
            "@lea's files take up 1 MB of their 1 MB. Their uploads are refused until they delete files.",
            "",
            "The limits are set on the server: STORAGE_QUOTA_DAILY_MB, STORAGE_QUOTA_TOTAL_MB, STORAGE_QUOTA_DRAFTS. At most one email per member and limit every 24 hours.",
            "",
            &format!("Review it in the moderation panel:\n{}/#admin=users", mail::app_url(&ctx.p)),
        ]
        .join("\n")
    );
}

/// Daily: a refusal emails when uploads go through again, in the moderator's language.
#[tokio::test]
async fn daily_refusal_emails_when_room_frees_up_in_french() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_DAILY_MB", "1")]).await;
    moderator(&ctx, "fr").await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let s = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    counted(&ctx, &ctx.creator, &[(MB, 2)]).await;
    let frees = format_utc(oldest_counted(&ctx).await + chrono::Duration::hours(24));
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 1).await.status, StatusCode::CONFLICT);
    let sent = alerted(&ctx, 1).await;
    assert_eq!((sent[0].1.as_str(), sent[0].2.as_str()), ("STORAGE_QUOTA_REACHED", "@lea a atteint la limite d'envoi quotidienne"));
    assert!(sent[0].3.starts_with(&format!("@lea a envoyé 1 Mo sur ses 1 Mo des dernières 24 heures. Ses envois sont refusés jusqu'au {frees}.")), "{}", sent[0].3);
}

/// Drafts: a refused new collection emails the count and the maximum.
#[tokio::test]
async fn draft_refusal_emails_the_count() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_DRAFTS", "1")]).await;
    moderator(&ctx, "en").await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    assert_eq!(new_series(&ctx, &cookie).await.status, StatusCode::OK);
    assert_eq!(new_series(&ctx, &cookie).await.status, StatusCode::CONFLICT);
    let sent = alerted(&ctx, 1).await;
    assert_eq!(sent[0].2, "@lea reached the draft limit");
    assert!(sent[0].3.starts_with("@lea has 1 draft collections (maximum 1). New collections are refused"), "{}", sent[0].3);
}

/// Near: an upload that brings the files to 80 % of the total limit emails the share; below it, nothing.
#[tokio::test]
async fn near_the_total_limit_emails_the_share() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_TOTAL_MB", "1")]).await;
    moderator(&ctx, "en").await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let s = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    holding(&ctx, &ctx.creator, MB / 2).await;
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 1).await.status, StatusCode::OK);
    quiet(&ctx, 0).await;
    holding(&ctx, &ctx.creator, MB * 3 / 10).await;
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 2).await.status, StatusCode::OK);
    let sent = alerted(&ctx, 1).await;
    assert_eq!((sent[0].1.as_str(), sent[0].2.as_str()), ("STORAGE_QUOTA_NEAR", "@lea has used 80% of their storage"));
    assert!(sent[0].3.starts_with("@lea's files take up 1 MB of their 1 MB. Uploads will be refused past 1 MB."), "{}", sent[0].3);
}

/// At most one email per member and limit in any 24 hours; other limits and other members are counted apart; refusals
/// at the same moment send one email.
#[tokio::test]
async fn at_most_one_email_per_member_and_limit_a_day() {
    let ctx = setup().await;
    let admin = moderator(&ctx, "en").await;
    let total = || vars! { "used" => 5, "limit" => 5 };
    alert_moderators(&ctx.p, &ctx.creator, "total", total()).await;
    alert_moderators(&ctx.p, &ctx.creator, "total", total()).await;
    assert_eq!(alerts(&ctx).await.len(), 1);
    alert_moderators(&ctx.p, &ctx.creator, "drafts", vars! { "count" => 1, "max" => 1 }).await;
    alert_moderators(&ctx.p, &admin, "total", total()).await;
    assert_eq!(alerts(&ctx).await.len(), 3);
    exec(&ctx, &format!(r#"UPDATE "StorageQuotaAlert" SET "sentAt" = "sentAt" - interval '24 hours' WHERE "userId" = '{}' AND "kind" = 'total'"#, ctx.creator)).await;
    alert_moderators(&ctx.p, &ctx.creator, "total", total()).await;
    assert_eq!(alerts(&ctx).await.len(), 4);
    let daily = || vars! { "used" => 1, "limit" => 1, "freesAt" => "x" };
    tokio::join!(
        alert_moderators(&ctx.p, &ctx.creator, "daily", daily()),
        alert_moderators(&ctx.p, &ctx.creator, "daily", daily()),
        alert_moderators(&ctx.p, &ctx.creator, "daily", daily()),
    );
    assert_eq!(alerts(&ctx).await.len(), 5);
}

/// A refused member keeps getting the error, without a second email the same day.
#[tokio::test]
async fn a_second_refusal_the_same_day_sends_nothing() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_TOTAL_MB", "1")]).await;
    moderator(&ctx, "en").await;
    set_flag(&ctx, "storageQuota", true).await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let s = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    holding(&ctx, &ctx.creator, MB).await;
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 1).await.status, StatusCode::CONFLICT);
    alerted(&ctx, 1).await;
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 1).await.status, StatusCode::CONFLICT);
    quiet(&ctx, 1).await;
}

/// Flag off and moderators: no email, nothing recorded.
#[tokio::test]
async fn no_email_with_the_flag_off_or_for_moderators() {
    let ctx = quota_ctx(&[("STORAGE_QUOTA_TOTAL_MB", "1"), ("STORAGE_QUOTA_DRAFTS", "1")]).await;
    moderator(&ctx, "en").await;
    let cookie = cookie_for(&ctx, &ctx.creator).await;
    let s = new_series(&ctx, &cookie).await.json()["id"].as_str().unwrap().to_string();
    holding(&ctx, &ctx.creator, MB).await;
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 1).await.status, StatusCode::OK);
    set_flag(&ctx, "storageQuota", true).await;
    exec(&ctx, &format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, ctx.creator)).await;
    assert_eq!(upload(&ctx, &cookie, &s, "photos", 2).await.status, StatusCode::OK);
    assert_eq!(new_series(&ctx, &cookie).await.status, StatusCode::OK);
    quiet(&ctx, 0).await;
    assert_eq!(scalar_i64(&ctx, r#"SELECT count(*) FROM "StorageQuotaAlert""#).await, 0);
}
