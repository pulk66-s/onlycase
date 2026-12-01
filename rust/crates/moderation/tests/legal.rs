//! # Feature: authorities: emergency takedown, legal holds, register of requisitions, export for an authority
//!
//! A moderator takes a photo, a collection or an account down at once (CSAM, or an order recorded in the register): hidden
//! everywhere, evidence under a legal hold, journaled, the statement of reasons sent unless the authority requires
//! confidentiality. Nothing shows it again (restore, unban, complaint reversal) while it is taken down or held. The super
//! admin keeps the register of requisitions (the accounts named are held), its private files, and exports one JSON package
//! per requisition whose SHA-256 is recorded; every view and export is journaled.
//!
//! ## What is tested
//! `moderation::legal` (`src/server/legal.ts`), `platform::legal_hold`, and the routes `GET /api/admin/legal`,
//! `POST /api/admin/legal/takedowns`, `GET /api/admin/requisitions`, `POST /api/admin/requisitions/{id}/export`: the tests of
//! `src/server/legal.test.ts` that belong to this crate.
//!
//! ## How
//! The fixtures of `common::setup` (the demo collection, its creator `lunarivera`, an admin, three fans owning a photo).
//! E-mails are read from the in-memory mailer.

mod common;

use common::{count, scalar, send, set, setup, setup_with, Ctx};
use moderation::dsa::{decide_on_complaint, submit_complaint};
use moderation::legal::{
    add_requisition_file, create_requisition, emergency_takedown, export_requisition, get_requisition, lift_takedown, list_takedowns, place_hold, requisition_file,
    send_deferred_statement, sha256_hex, HoldInput, RequisitionInput, TakedownInput,
};
use moderation::moderation::{restore_photo, restore_series, unban_user};
use platform::legal_hold::{is_photo_held, is_user_held, under_takedown};
use platform::{ErrorCode, Settings};
use serde_json::Value;

fn code<T: std::fmt::Debug>(r: platform::Result<T>) -> ErrorCode {
    r.unwrap_err().code().expect("an app error")
}

fn csam(ctx: &Ctx) -> TakedownInput {
    TakedownInput { target_type: "PHOTO".into(), reference: ctx.photo.clone(), ground: "CSAM".into(), facts: "Image of a minor reported to PHAROS.".into(), ..Default::default() }
}

fn statements(ctx: &Ctx) -> Vec<String> {
    ctx.p.mailer.sent().into_iter().filter(|m| m.subject.starts_with("Moderation decision: statement of reasons")).map(|m| m.text).collect()
}

async fn conn(ctx: &Ctx) -> sqlx::pool::PoolConnection<sqlx::Postgres> {
    ctx.pool().acquire().await.unwrap()
}

fn requisition(accounts: &[&str]) -> RequisitionInput {
    RequisitionInput {
        authority: "Brigade de protection des mineurs".into(),
        reference: "PV 2026/123".into(),
        received_at: "2026-11-30T10:00:00Z".into(),
        subject: "Identification".into(),
        accounts: accounts.iter().map(|a| a.to_string()).collect(),
        requested: vec!["connectionLogs".into(), "purchases".into(), "messages".into(), "moderation".into()],
        confidential: true,
        ..Default::default()
    }
}

/// A photo is hidden at once, its evidence held (the photo, the creator's connection logs and, for CSAM, the creator's
/// account), the takedown journaled and the statement of reasons sent; nothing restores it until the takedown is lifted.
#[tokio::test]
async fn a_photo_is_taken_down_at_once_with_its_evidence_held() {
    let ctx = setup().await;
    let (id, sent) = emergency_takedown(&ctx.p, &ctx.admin, &csam(&ctx)).await.unwrap();
    assert!(sent);
    assert!(ctx.is_hidden(&ctx.photo).await);
    let holds: Vec<(String, String)> =
        sqlx::query_as(r#"SELECT "entityType"::text, "entityId" FROM "LegalHold" WHERE "takedownId" = $1 ORDER BY 1"#).bind(&id).fetch_all(ctx.pool()).await.unwrap();
    let creator = ctx.demo.creator_user_id.clone();
    assert_eq!(holds, vec![("CONNECTION_LOGS".into(), creator.clone()), ("PHOTO".into(), ctx.photo.clone()), ("USER".into(), creator.clone())]);
    assert!(is_photo_held(&mut *conn(&ctx).await, &ctx.photo).await.unwrap());
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = 'EMERGENCY_TAKEDOWN'"#).await, 1);
    assert_eq!(statements(&ctx).len(), 1);
    let (decision, ground, target): (String, String, String) =
        sqlx::query_as(r#"SELECT "decision"::text, "ground"::text, "targetId" FROM "Statement""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((decision.as_str(), ground.as_str(), target.as_str()), ("REMOVED", "ILLEGAL", ctx.photo.as_str()));

    assert_eq!(code(restore_photo(&ctx.p, &ctx.admin, &ctx.photo, None).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(emergency_takedown(&ctx.p, &ctx.admin, &csam(&ctx)).await), ErrorCode::INVALID_INPUT);
    lift_takedown(&ctx.p, &ctx.admin, &id, Some("Reviewed")).await.unwrap();
    restore_photo(&ctx.p, &ctx.admin, &ctx.photo, None).await.unwrap();
    assert!(!ctx.is_hidden(&ctx.photo).await);
    // The holds stay until lifted on their own.
    assert!(is_photo_held(&mut *conn(&ctx).await, &ctx.photo).await.unwrap());
}

/// A collection: suspended, marked taken down, every photo hidden; it cannot be restored until lifted.
#[tokio::test]
async fn a_collection_is_taken_down_with_all_its_photos() {
    let ctx = setup().await;
    let input = TakedownInput { target_type: "SERIES".into(), reference: ctx.demo.series_slug.clone(), ground: "CSAM".into(), facts: "f".into(), ..Default::default() };
    let (id, _) = emergency_takedown(&ctx.p, &ctx.admin, &input).await.unwrap();
    assert_eq!(ctx.series_status().await, "SUSPENDED");
    assert_eq!(count(ctx.pool(), &format!(r#"SELECT count(*) FROM "Photo" WHERE "seriesId" = '{}' AND "hiddenAt" IS NULL"#, ctx.demo.series_id)).await, 0);
    assert!(under_takedown(&mut *conn(&ctx).await, "series", &ctx.demo.series_id).await.unwrap());
    assert_eq!(code(restore_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, None).await), ErrorCode::INVALID_INPUT);
    lift_takedown(&ctx.p, &ctx.admin, &id, Some("Order withdrawn")).await.unwrap();
    assert!(!under_takedown(&mut *conn(&ctx).await, "series", &ctx.demo.series_id).await.unwrap());
}

/// An account: banned and marked; no unban while taken down; an order needs its entry in the register.
#[tokio::test]
async fn an_account_is_taken_down_and_an_order_needs_the_register() {
    let ctx = setup().await;
    let mut no_req = csam(&ctx);
    no_req.ground = "AUTHORITY_ORDER".into();
    assert_eq!(code(emergency_takedown(&ctx.p, &ctx.admin, &no_req).await), ErrorCode::INVALID_INPUT);
    let req = create_requisition(&ctx.p, &ctx.admin, &RequisitionInput { accounts: vec![], ..requisition(&[]) }).await.unwrap();
    let input = TakedownInput { target_type: "USER".into(), reference: "@lunarivera".into(), ground: "AUTHORITY_ORDER".into(), requisition_id: Some(req), facts: "Order of the court.".into(), ..Default::default() };
    emergency_takedown(&ctx.p, &ctx.admin, &input).await.unwrap();
    let creator = &ctx.demo.creator_user_id;
    let banned: bool = scalar(ctx.pool(), &format!(r#"SELECT "bannedAt" IS NOT NULL AND "takenDownAt" IS NOT NULL FROM "User" WHERE "id" = '{creator}'"#)).await;
    assert!(banned);
    assert_eq!(code(unban_user(&ctx.p, &ctx.admin, creator, None).await), ErrorCode::INVALID_INPUT);
    assert!(under_takedown(&mut *conn(&ctx).await, "photo", &ctx.photo).await.unwrap());
}

/// Confidential: no statement, a date or a condition required, sent later by hand (once).
#[tokio::test]
async fn a_confidential_takedown_sends_the_statement_later() {
    let ctx = setup().await;
    let mut input = csam(&ctx);
    input.confidential = true;
    input.confidential_reason = Some("Investigation".into());
    assert_eq!(code(emergency_takedown(&ctx.p, &ctx.admin, &input).await), ErrorCode::INVALID_INPUT);
    input.notify_condition = Some("When the investigators allow it".into());
    let (id, sent) = emergency_takedown(&ctx.p, &ctx.admin, &input).await.unwrap();
    assert!(!sent);
    assert!(statements(&ctx).is_empty());
    let listed = list_takedowns(&ctx.p).await.unwrap();
    assert_eq!((listed[0]["confidential"].clone(), listed[0]["statementSent"].clone()), (Value::Bool(true), Value::Bool(false)));
    send_deferred_statement(&ctx.p, &ctx.admin, &id).await.unwrap();
    assert_eq!(statements(&ctx).len(), 1);
    assert_eq!(code(send_deferred_statement(&ctx.p, &ctx.admin, &id).await), ErrorCode::INVALID_INPUT);
}

/// A complaint reversal never undoes a takedown under an active hold.
#[tokio::test]
async fn a_complaint_reversal_never_undoes_a_held_takedown() {
    let ctx = setup().await;
    emergency_takedown(&ctx.p, &ctx.admin, &csam(&ctx)).await.unwrap();
    let text = statements(&ctx).remove(0);
    let start = text.find("http://").unwrap();
    let url = url::Url::parse(text[start..].split_whitespace().next().unwrap()).unwrap();
    let get = |k: &str| url.query_pairs().find(|(q, _)| q == k).map(|(_, v)| v.to_string()).unwrap();
    submit_complaint(&ctx.p, "s", &get("s"), &get("t"), "I contest", "203.0.113.5").await.unwrap();
    let complaint: String = scalar(ctx.pool(), r#"SELECT "id" FROM "Complaint""#).await;
    let restored = decide_on_complaint(&ctx.p, &ctx.admin, &complaint, "REVERSED", "Mistake").await.unwrap();
    assert!(!restored);
    assert!(ctx.is_hidden(&ctx.photo).await);
}

/// The register: the accounts named are held, every view and file download journaled, files kept privately byte for
/// byte, one package whose SHA-256 is recorded; identity with the KYC status, never the documents.
#[tokio::test]
async fn the_register_holds_journals_and_exports_one_hashed_package() {
    let dir = std::env::temp_dir().join(format!("oc-legal-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let ctx = setup_with(Settings::development().with("STORAGE_DIR", dir.to_str().unwrap())).await;
    let fan = ctx.fans[0].clone();
    set(ctx.pool(), &format!(r#"INSERT INTO "ConnectionLog" ("id", "userId", "ip", "method", "success") VALUES ('cl1', '{fan}', '203.0.113.9', 'password', true)"#)).await;
    set(
        ctx.pool(),
        &format!(r#"INSERT INTO "KycSession" ("id", "creatorId", "provider", "externalId", "url", "status", "updatedAt") VALUES ('k1', '{}', 'mock', 'k1', 'https://kyc.test/doc', 'APPROVED', now())"#, ctx.demo.creator_id),
    )
    .await;
    let creator = ctx.demo.creator_id.clone();
    set(ctx.pool(), &format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('named', '{fan}', '{creator}')"#)).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('mn', 'named', '{fan}', 'named message')"#)).await;
    let other = common::member(ctx.pool(), "zed").await;
    set(ctx.pool(), &format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('cr-zed', '{other}', 'zed', 'Zed')"#)).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('unnamed', '{fan}', 'cr-zed')"#)).await;
    set(ctx.pool(), &format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('mu', 'unnamed', '{fan}', 'not named')"#)).await;
    let id = create_requisition(&ctx.p, &ctx.admin, &RequisitionInput { conversations: vec!["named".into()], ..requisition(&["fan0", "@lunarivera"]) }).await.unwrap();
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "LegalHold" WHERE "entityType" = 'CONVERSATION' AND "entityId" = 'named'"#).await, 1);
    assert!(is_user_held(&mut *conn(&ctx).await, &fan).await.unwrap());
    assert!(is_user_held(&mut *conn(&ctx).await, &ctx.demo.creator_user_id).await.unwrap());
    let r = get_requisition(&ctx.p, &ctx.admin, &id).await.unwrap();
    assert_eq!(r["accounts"][0]["username"], "fan0");
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = 'VIEW_REQUISITION'"#).await, 1);

    let pdf = b"%PDF-1.4\n% test\n".to_vec();
    let file = add_requisition_file(&ctx.p, &ctx.admin, &id, "réquisition.pdf", pdf.clone()).await.unwrap();
    assert_eq!(code(add_requisition_file(&ctx.p, &ctx.admin, &id, "x.html", b"<html>".to_vec()).await), ErrorCode::INVALID_INPUT);
    let (_, key, data) = requisition_file(&ctx.p, &ctx.admin, &file).await.unwrap();
    assert_eq!(data, pdf);
    assert!(key.starts_with("legal/") && key.ends_with(".pdf"));
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = 'VIEW_REQUISITION_FILE'"#).await, 1);

    let out = export_requisition(&ctx.p, &ctx.admin, &id).await.unwrap();
    assert_eq!(sha256_hex(&out.bytes), out.sha256);
    let pkg: Value = serde_json::from_slice(&out.bytes).unwrap();
    assert_eq!(pkg["format"], "onlycase-requisition-export/1");
    assert_eq!(pkg["requisition"]["reference"], "PV 2026/123");
    assert_eq!(pkg["accounts"][0]["identity"]["email"], "fan0@test.local");
    assert_eq!(pkg["accounts"][0]["connectionLogs"][0]["ip"], "203.0.113.9");
    assert_eq!(pkg["accounts"][1]["identity"]["creator"]["kycStatus"], "APPROVED");
    assert!(pkg["accounts"][0].get("openings").is_none());
    // Minimisation: only the conversation the requisition names, and the package says so.
    assert_eq!(pkg["requisition"]["messages"], serde_json::json!({ "scope": "named", "conversations": ["named"] }));
    assert_eq!(pkg["accounts"][0]["conversations"].as_array().unwrap().len(), 1);
    assert!(!String::from_utf8_lossy(&out.bytes).contains("not named"));
    moderation::legal::list_requisitions(&ctx.p, &ctx.admin).await.unwrap();
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = 'VIEW_REQUISITION' AND "targetId" = 'register'"#).await, 1);
    assert!(!String::from_utf8_lossy(&out.bytes).contains("kyc.test"));
    let (sha, size): (String, i32) = sqlx::query_as(r#"SELECT "sha256", "size" FROM "RequisitionExport""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((sha, size as usize), (out.sha256.clone(), out.bytes.len()));
    assert_eq!(count(ctx.pool(), r#"SELECT count(*) FROM "ModerationLog" WHERE "action" = 'EXPORT_REQUISITION'"#).await, 1);
}

/// In production without SUPER_ADMIN_EMAIL, nobody gets in (demo ADMIN accounts may exist there), and the page is told why.
#[tokio::test]
async fn in_production_the_register_needs_super_admin_email() {
    let ctx = setup_with(Settings::development().with("NODE_ENV", "production")).await;
    let token = ctx.session_for(&ctx.admin).await;
    let (status, body, _) = send(&ctx.p, "GET", "/api/admin/legal", Some(&token), None).await;
    assert_eq!(status.as_u16(), 200);
    assert_eq!(body["access"], serde_json::json!({ "register": false, "fallback": false, "missing": true }));
    assert_eq!(send(&ctx.p, "GET", "/api/admin/requisitions", Some(&token), None).await.0.as_u16(), 404);
}

/// A taken-down draft cannot be approved once submitted.
#[tokio::test]
async fn a_taken_down_collection_cannot_be_approved() {
    let ctx = setup().await;
    let input = TakedownInput { target_type: "SERIES".into(), reference: ctx.demo.series_id.clone(), ground: "CSAM".into(), facts: "f".into(), ..Default::default() };
    emergency_takedown(&ctx.p, &ctx.admin, &input).await.unwrap();
    set(ctx.pool(), &format!(r#"UPDATE "Series" SET "status" = 'IN_REVIEW' WHERE "id" = '{}'"#, ctx.demo.series_id)).await;
    assert_eq!(code(moderation::moderation::approve_series(&ctx.p, &ctx.admin, &ctx.demo.series_id, None).await), ErrorCode::INVALID_INPUT);
}

/// The super admin only; any ADMIN while SUPER_ADMIN_EMAIL is unset (and told so); a manual hold on an address.
#[tokio::test]
async fn the_register_is_the_super_admins_only() {
    let ctx = setup_with(Settings::development().with("SUPER_ADMIN_EMAIL", "boss@test.local")).await;
    let token = ctx.session_for(&ctx.admin).await;
    // The fixture's admin is not the super admin: the moderation tools themselves are refused.
    assert_eq!(send(&ctx.p, "GET", "/api/admin/requisitions", Some(&token), None).await.0.as_u16(), 404);
    let open = setup().await;
    let token = open.session_for(&open.admin).await;
    let (status, body, _) = send(&open.p, "GET", "/api/admin/legal", Some(&token), None).await;
    assert_eq!(status.as_u16(), 200);
    assert_eq!(body["access"], serde_json::json!({ "register": true, "fallback": true, "missing": false }));
    let id = create_requisition(&open.p, &open.admin, &requisition(&["fan1"])).await.unwrap();
    let (status, _, headers) = send(&open.p, "POST", &format!("/api/admin/requisitions/{id}/export"), Some(&token), None).await;
    assert_eq!(status.as_u16(), 200);
    let recorded: String = scalar(open.pool(), r#"SELECT "sha256" FROM "RequisitionExport""#).await;
    assert_eq!(headers.get("x-content-sha256").unwrap().to_str().unwrap(), recorded);
    place_hold(&open.p, &open.admin, &HoldInput { entity_type: "EMAIL".into(), reference: "Someone@Else.fr".into(), reason: "r".into(), ..Default::default() }).await.unwrap();
    let held: String = scalar(open.pool(), r#"SELECT "entityId" FROM "LegalHold" WHERE "entityType" = 'EMAIL'"#).await;
    assert_eq!(held, "someone@else.fr");
}
