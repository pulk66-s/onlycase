//! # Feature: erasing an account (GDPR art. 17)
//!
//! The member erases their account with their password (when the account has one). The `User` row stays,
//! pseudonymised (`deleted-<id>@deleted.invalid`), so the draw log, purchases and moderation evidence stay
//! consistent; everything that identifies the person goes: sessions, email tokens, email log, beta access request,
//! feedback, feature requests and their files, feature votes and follows (comments emptied in place), beta points,
//! favourite cases, blocks, open trades, messages (except those a report relies
//! on, blanked), conversations no report points to. Subscriptions end (`ACCOUNT_CLOSED`). A creator's collections and
//! drops go off sale, the profile becomes "Deleted creator". The address can be used again. A banned account can't
//! erase itself, and an erased one is gone (`NOT_FOUND`).
//!
//! ## What is tested
//! `account_deletion::delete_account`.
//!
//! ## How
//! Port of `describe("deleteAccount")` of `account-deletion.test.ts` and of the beta part of `beta.test.ts`, plus
//! every table it touches; the state is built and read back in SQL.

mod common;

use common::{code, setup, signup, PASSWORD};
use identity::account_deletion::delete_account;
use platform::ErrorCode;

/// Personal data is wiped, the row kept, the password required; sessions go; the address can sign up again.
#[tokio::test]
async fn wipes_personal_data_and_keeps_the_row_and_needs_the_password() {
    let ctx = setup().await;
    let u = ctx.member("ann", Some("correct horse battery 9!")).await;
    ctx.session_for(&u.id).await;
    let wrong = delete_account(&ctx.p, &u.id, Some("wrong")).await.unwrap_err();
    assert_eq!((wrong.code(), wrong.message()), (Some(ErrorCode::INVALID_CREDENTIALS), "Wrong password.".to_string()));
    assert_eq!(code(delete_account(&ctx.p, &u.id, None).await), ErrorCode::INVALID_CREDENTIALS);
    delete_account(&ctx.p, &u.id, Some("correct horse battery 9!")).await.unwrap();
    let after = ctx.user_by_id(&u.id).await;
    assert_eq!(after.email, format!("deleted-{}@deleted.invalid", u.id));
    assert_eq!(after.username, format!("deleted-{}", u.id));
    assert_eq!((after.password_hash, after.google_id, after.email_verified_at, after.age_verified_at), (None, None, None, None));
    assert!(after.deleted_at.is_some());
    assert_eq!(ctx.count("Session", &format!(r#""userId" = '{}'"#, u.id)).await, 0);
    assert_eq!(code(delete_account(&ctx.p, &u.id, None).await), ErrorCode::NOT_FOUND);
    identity::accounts::register(&ctx.p, signup("ann@test.local", "ann")).await.unwrap();
    platform::background::settle().await;
}

/// Messages and conversations are deleted, but those a report relies on are kept (body blanked, snapshot intact).
#[tokio::test]
async fn deletes_messages_and_conversations_but_keeps_those_a_report_relies_on() {
    let ctx = setup().await;
    let buyer = ctx.member("bob", None).await;
    let owner = ctx.member("cat", None).await;
    let dan = ctx.member("dan", None).await;
    for (id, user, handle) in [("cr-cat", &owner.id, "cat"), ("cr-dan", &dan.id, "dan")] {
        ctx.exec(&format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('{id}', '{user}', '{handle}', '{handle}')"#)).await;
    }
    ctx.exec(&format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('kept', '{}', 'cr-cat'), ('gone', '{}', 'cr-dan')"#, buyer.id, buyer.id)).await;
    ctx.exec(&format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('m1', 'kept', '{0}', 'bad words'), ('m2', 'gone', '{0}', 'hello'), ('m3', 'kept', '{0}', 'plain')"#, buyer.id)).await;
    ctx.exec(&format!(
        r#"INSERT INTO "MessageReport" ("id", "reporterId", "reportedUserId", "conversationId", "messageId", "bodySnapshot", "reason") VALUES ('r1', '{}', '{}', 'kept', 'm1', 'bad words', 'HARASSMENT')"#,
        owner.id, buyer.id
    ))
    .await;
    delete_account(&ctx.p, &buyer.id, None).await.unwrap();
    let body: String = sqlx::query_scalar(r#"SELECT "body" FROM "Message" WHERE "id" = 'm1'"#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(body, "[deleted]");
    let snapshot: Option<String> = sqlx::query_scalar(r#"SELECT "bodySnapshot" FROM "MessageReport""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(snapshot.as_deref(), Some("bad words"));
    assert_eq!(ctx.count("Message", r#""id" = 'm3'"#).await, 0);
    assert_eq!(ctx.count("Conversation", r#""id" = 'gone'"#).await, 0);
    assert_eq!(ctx.count("Conversation", r#""id" = 'kept'"#).await, 1);
}

/// A creator's collections (LIVE, DRAFT) are archived, drops and plans go off sale, the profile is anonymised.
#[tokio::test]
async fn takes_a_creators_draws_off_sale() {
    let ctx = setup().await;
    let demo = test_support::create_demo_series(ctx.pool(), "", None).await;
    ctx.exec(&format!(
        r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval") VALUES ('plan', '{}', '{}', 'Monthly', 999, 30, 4)"#,
        demo.creator_id, demo.case_id
    ))
    .await;
    ctx.exec(&format!(r#"UPDATE "Creator" SET "bio" = 'hi' WHERE "id" = '{}'"#, demo.creator_id)).await;
    delete_account(&ctx.p, &demo.creator_user_id, None).await.unwrap();
    let status: String = sqlx::query_scalar(r#"SELECT "status"::text FROM "Series""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(status, "ARCHIVED");
    let (active, bio, name, handle): (bool, Option<String>, String, String) =
        sqlx::query_as(r#"SELECT "active", "bio", "displayName", "handle" FROM "Creator""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((active, bio, name.as_str(), handle), (false, None, "Deleted creator", format!("deleted-{}", demo.creator_id)));
    assert_eq!(ctx.count("Case", r#""active" = true"#).await, 0);
    assert_eq!(ctx.count("SubscriptionPlan", r#""active" = true"#).await, 0);
}

/// A banned account can't erase itself.
#[tokio::test]
async fn a_banned_account_can_not_erase_itself() {
    let ctx = setup().await;
    let u = ctx.member("ann", None).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "bannedAt" = now() WHERE "id" = '{}'"#, u.id)).await;
    let err = delete_account(&ctx.p, &u.id, None).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::FORBIDDEN), "This account is suspended; contact support to delete it.".to_string()));
}

/// Access request, feedback, feature requests (and their files), votes and follows, beta points, blocks, email tokens,
/// email log and open trades go; comments on others' requests are emptied in place; subscriptions end with ACCOUNT_CLOSED.
#[tokio::test]
async fn erases_the_beta_data_blocks_tokens_email_log_trades_and_ends_subscriptions() {
    let dir = std::env::temp_dir().join(format!("oc-identity-{}", uuid_like()));
    std::fs::create_dir_all(dir.join("attachments")).unwrap();
    let ctx = common::setup_with(common::settings().with("STORAGE_DIR", dir.to_str().unwrap())).await;
    ctx.set_flag("beta", false).await;
    identity::accounts::register(&ctx.p, signup("jeanne@test.local", "jeanne")).await.unwrap();
    platform::background::settle().await;
    let u = ctx.user("jeanne@test.local").await;
    let other = ctx.member("other", None).await;
    let demo = test_support::create_demo_series(ctx.pool(), "", None).await;
    let key = "attachments/0123456789abcdef0123456789abcdef.webp";
    std::fs::write(dir.join(key), b"png").unwrap();
    let (id, oid) = (&u.id, &other.id);
    for sql in [
        r#"INSERT INTO "AccessRequest" ("id", "email", "firstName", "lastName") VALUES ('ar', 'jeanne@test.local', 'Jeanne', 'Martin')"#.to_string(),
        format!(r#"INSERT INTO "Feedback" ("id", "userId", "kind", "message") VALUES ('fb', '{id}', 'IDEA', 'More collections')"#),
        format!(r#"INSERT INTO "FeatureRequest" ("id", "userId", "title", "description") VALUES ('fr', '{id}', 'T', 'D')"#),
        format!(r#"INSERT INTO "FeatureRequestAttachment" ("id", "requestId", "name", "storageKey", "size") VALUES ('fa', 'fr', 'a.png', '{key}', 3)"#),
        format!(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ('bp', '{id}', 'FEATURE_ACCEPTED', 'fr', 5)"#),
        format!(r#"INSERT INTO "UserBlock" ("blockerId", "blockedId") VALUES ('{oid}', '{id}')"#),
        format!(r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval") VALUES ('plan', '{}', '{}', 'M', 999, 30, 4)"#, demo.creator_id, demo.case_id),
        format!(r#"INSERT INTO "Subscription" ("id", "userId", "planId", "status", "priceCents", "intervalDays", "casesPerInterval") VALUES ('sub', '{id}', 'plan', 'ACTIVE', 999, 30, 4)"#),
        format!(r#"INSERT INTO "TradeOffer" ("id", "senderId", "recipientId", "expiresAt") VALUES ('tr', '{id}', '{oid}', now() + interval '1 day')"#),
        // On another member's request: her comment (answered by the author), her vote and her follow.
        format!(r#"INSERT INTO "FeatureRequest" ("id", "userId", "title", "description") VALUES ('fr2', '{oid}', 'Sound', 'D')"#),
        format!(r#"INSERT INTO "FeatureComment" ("id", "requestId", "userId", "body") VALUES ('c1', 'fr2', '{id}', 'my opinion')"#),
        format!(r#"INSERT INTO "FeatureComment" ("id", "requestId", "userId", "parentId", "body") VALUES ('c2', 'fr2', '{oid}', 'c1', 'thanks')"#),
        format!(r#"INSERT INTO "FeatureVote" ("requestId", "userId", "value") VALUES ('fr2', '{id}', 1)"#),
        format!(r#"INSERT INTO "FeatureFollow" ("requestId", "userId") VALUES ('fr2', '{id}'), ('fr2', '{oid}')"#),
        // Favourite cases: hers go, the other member's stay.
        format!(r#"INSERT INTO "Favourite" ("userId", "caseId") VALUES ('{id}', '{0}'), ('{oid}', '{0}')"#, demo.case_id),
        // Card combat: her games and her progress go.
        format!(r#"INSERT INTO "CombatGame" ("id", "userId", "trainerLevel", "rulesVersion", "seedHash", "decks", "updatedAt") VALUES ('cg', '{id}', 1, 'combat-v1', 'h', '{{}}', now())"#),
        format!(r#"INSERT INTO "CombatProgress" ("userId", "badges", "updatedAt") VALUES ('{id}', ARRAY['first-win'], now())"#),
    ] {
        ctx.exec(&sql).await;
    }
    assert!(ctx.count("EmailLog", r#""to" = 'jeanne@test.local'"#).await > 0);
    assert!(ctx.count("EmailToken", "").await > 0);
    delete_account(&ctx.p, id, Some(PASSWORD)).await.unwrap();
    for table in ["AccessRequest", "Feedback", "FeatureRequestAttachment", "BetaPoint", "UserBlock", "EmailToken", "FeatureVote", "CombatGame", "CombatProgress"] {
        assert_eq!(ctx.count(table, "").await, 0, "{table}");
    }
    assert_eq!(ctx.count("FeatureRequest", &format!(r#""userId" = '{id}'"#)).await, 0);
    // Her comment stays in the other member's thread, emptied like a removed one; the reply is untouched.
    let comments: Vec<(String, String, bool)> =
        sqlx::query_as(r#"SELECT "id", "body", "deletedAt" IS NOT NULL FROM "FeatureComment" ORDER BY "id""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(comments, vec![("c1".into(), String::new(), true), ("c2".into(), "thanks".into(), false)]);
    let follows: Vec<String> = sqlx::query_scalar(r#"SELECT "userId" FROM "FeatureFollow""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(follows, vec![oid.clone()]);
    let favourites: Vec<String> = sqlx::query_scalar(r#"SELECT "userId" FROM "Favourite""#).fetch_all(ctx.pool()).await.unwrap();
    assert_eq!(favourites, vec![oid.clone()]);
    assert_eq!(ctx.count("EmailLog", r#""to" = 'jeanne@test.local'"#).await, 0);
    assert!(!dir.join(key).exists(), "the attachment file is deleted");
    let (status, reason): (String, Option<String>) = sqlx::query_as(r#"SELECT "status"::text, "endReason" FROM "Subscription""#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((status.as_str(), reason.as_deref()), ("ENDED", Some("ACCOUNT_CLOSED")));
    let trade: String = sqlx::query_scalar(r#"SELECT "status"::text FROM "TradeOffer""#).fetch_one(ctx.pool()).await.unwrap();
    assert_ne!(trade, "PENDING");
    let _ = std::fs::remove_dir_all(dir);
}

fn uuid_like() -> String {
    format!("{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos())
}

/// Port of beta.test.ts: the export holds the beta access request and the feedback; erasing the account removes both.
#[tokio::test]
async fn erases_the_request_on_account_deletion_and_includes_it_in_the_data_export() {
    let ctx = common::setup_with(common::settings()).await; // closed beta
    let admin = ctx.member("admin", None).await;
    identity::access_requests::request_access(&ctx.p, identity::access_requests::AccessInput { email: "Jeanne@Test.local", first_name: "Jeanne", last_name: "Martin", username: "jeanne_m", creator: false, message: None, locale: None, referral_code: None }).await.unwrap();
    let id: String = sqlx::query_scalar(r#"SELECT "id" FROM "AccessRequest""#).fetch_one(ctx.pool()).await.unwrap();
    identity::access_requests::decide_access_request(&ctx.p, &id, true, Some(&admin.id)).await.unwrap();
    let token = ctx.invite_token("jeanne@test.local");
    let user_id = identity::accounts::register(&ctx.p, identity::accounts::SignUp { invite_token: Some(&token), ..signup("", "jeanne") }).await.unwrap().unwrap();
    platform::background::settle().await;
    engagement::beta::send_feedback(&ctx.p, &user_id, engagement::beta::FeedbackInput { kind: "IDEA", message: "More collections", page: None, user_agent: None }).await.unwrap();
    let data = identity::profile::export_user_data(&ctx.p, &user_id).await.unwrap();
    assert_eq!(data.beta_access_request.as_ref().unwrap().first_name, "Jeanne");
    assert_eq!(data.feedback.iter().map(|f| (f.kind.as_str(), f.message.as_str())).collect::<Vec<_>>(), vec![("IDEA", "More collections")]);
    delete_account(&ctx.p, &user_id, Some(PASSWORD)).await.unwrap();
    assert_eq!(ctx.count("AccessRequest", "").await, 0);
    assert_eq!(ctx.count("Feedback", "").await, 0);
}

/// DSA (GDPR): the export lists the notices the member filed (signed in, or with their address), the statements of reasons
/// about them and their complaints; erasing the account removes the notifier's name and address from the notices it filed,
/// which stay for their retention period.
#[tokio::test]
async fn dsa_notices_statements_and_complaints_are_exported_and_the_notifier_anonymised() {
    let ctx = setup().await;
    let u = ctx.member("bob", None).await;
    let email: String = sqlx::query_scalar(r#"SELECT "email" FROM "User" WHERE "id" = $1"#).bind(&u.id).fetch_one(ctx.pool()).await.unwrap();
    ctx.exec(&format!(
        r#"INSERT INTO "Notice" ("id", "targetType", "targetId", "targetLabel", "location", "reason", "explanation", "notifierName", "notifierEmail", "notifierId", "status", "decision", "resolvedAt")
           VALUES ('n1', 'PHOTO', 'p', 'Photo', 'x', 'PRIVACY', 'mine', 'Bob', '{email}', '{0}', 'DECIDED', 'NO_ACTION', now()),
                  ('n2', 'PHOTO', 'p', 'Photo', 'x', 'PRIVACY', 'signed out', 'Bob', '{email}', NULL, 'OPEN', NULL, NULL),
                  ('n3', 'PHOTO', 'p', 'Photo', 'x', 'PRIVACY', 'someone else', 'Zoe', 'zoe@x.fr', NULL, 'OPEN', NULL, NULL)"#,
        u.id
    ))
    .await;
    ctx.exec(&format!(
        r#"INSERT INTO "Statement" ("id", "userId", "decision", "targetType", "targetId", "targetLabel", "ground", "clause", "facts", "appealTokenHash")
           VALUES ('s1', '{}', 'REMOVED', 'photo', 'p', 'Photo', 'TERMS', 'c', 'Facts for you.', 'h1')"#,
        u.id
    ))
    .await;
    ctx.exec(r#"INSERT INTO "Complaint" ("id", "statementId", "body") VALUES ('k1', 's1', 'I disagree'), ('k2', NULL, 'Look again')"#).await;
    ctx.exec(r#"UPDATE "Complaint" SET "noticeId" = 'n1' WHERE "id" = 'k2'"#).await;
    let data = serde_json::to_value(identity::profile::export_user_data(&ctx.p, &u.id).await.unwrap()).unwrap();
    let ids: Vec<&str> = data["dsa"]["noticesFiled"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["n1", "n2"]);
    assert_eq!(data["dsa"]["statementsReceived"][0]["facts"], "Facts for you.");
    let refs: Vec<&str> = data["dsa"]["complaints"].as_array().unwrap().iter().map(|c| c["decisionRef"].as_str().unwrap()).collect();
    assert_eq!(refs.len(), 2);
    assert!(refs.contains(&"s1") && refs.contains(&"n1"));

    delete_account(&ctx.p, &u.id, None).await.unwrap();
    assert_eq!(ctx.count("Notice", r#""notifierName" IS NULL AND "notifierEmail" IS NULL"#).await, 2);
    assert_eq!(ctx.count("Notice", r#""id" = 'n3' AND "notifierEmail" = 'zoe@x.fr'"#).await, 1);
    assert_eq!(ctx.count("Statement", "").await, 1);
}

/// Legal hold on the account: closed at once (no credential, no session) but identifiable; the erasure is deferred, journaled,
/// and completes once the hold is lifted.
#[tokio::test]
async fn defers_the_erasure_of_a_held_account_until_the_hold_is_lifted() {
    let ctx = setup().await;
    let u = ctx.member("fay", Some("correct horse battery 9!")).await;
    let admin = ctx.member("boss", None).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = '{}'"#, admin.id)).await;
    ctx.session_for(&u.id).await;
    let hold = moderation::legal::place_hold(&ctx.p, &admin.id, &moderation::legal::HoldInput { entity_type: "USER".into(), reference: "fay".into(), reason: "Requisition PV-2".into(), ..Default::default() })
        .await
        .unwrap();
    assert!(delete_account(&ctx.p, &u.id, Some("correct horse battery 9!")).await.unwrap());
    let after = ctx.user_by_id(&u.id).await;
    assert_eq!((after.email.as_str(), after.username.as_str()), ("fay@test.local", "fay"));
    assert_eq!((after.password_hash, after.email_verified_at), (None, None));
    assert!(after.deleted_at.is_some());
    assert_eq!(ctx.count("Session", &format!(r#""userId" = '{}'"#, u.id)).await, 0);
    assert_eq!(ctx.count("ModerationLog", r#""action" = 'DEFER_ERASURE'"#).await, 1);
    assert_eq!(ctx.count("User", &format!(r#""id" = '{}' AND "erasureDeferredAt" IS NOT NULL"#, u.id)).await, 1);
    // Nothing more while the hold is there.
    assert_eq!(identity::account_deletion::complete_deferred_erasures(&ctx.p).await.unwrap(), 0);

    moderation::legal::lift_hold(&ctx.p, &admin.id, &hold, Some("Case closed")).await.unwrap();
    assert_eq!(identity::account_deletion::complete_deferred_erasures(&ctx.p).await.unwrap(), 1);
    let erased = ctx.user_by_id(&u.id).await;
    assert_eq!(erased.email, format!("deleted-{}@deleted.invalid", u.id));
    assert_eq!(ctx.count("User", &format!(r#""id" = '{}' AND "erasureDeferredAt" IS NULL"#, u.id)).await, 1);
    assert_eq!(ctx.count("ModerationLog", r#""action" = 'COMPLETE_ERASURE'"#).await, 1);
}

/// A held conversation keeps its messages; the rest of the account is erased; lifting the hold erases them too.
#[tokio::test]
async fn a_held_conversation_keeps_its_messages_until_the_hold_ends() {
    let ctx = setup().await;
    let buyer = ctx.member("gil", None).await;
    let owner = ctx.member("hal", None).await;
    let admin = ctx.member("boss", None).await;
    ctx.exec(&format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('cr-hal', '{}', 'hal', 'Hal')"#, owner.id)).await;
    ctx.exec(&format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('held', '{}', 'cr-hal')"#, buyer.id)).await;
    ctx.exec(&format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('m1', 'held', '{}', 'evidence')"#, buyer.id)).await;
    ctx.exec(&format!(r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason", "createdById") VALUES ('h1', 'CONVERSATION', 'held', 'c', 'r', '{}')"#, admin.id)).await;
    assert!(delete_account(&ctx.p, &buyer.id, None).await.unwrap());
    // Who wrote a held message is part of the evidence: the identity stays.
    assert_eq!(ctx.user_by_id(&buyer.id).await.email, "gil@test.local");
    let body: String = sqlx::query_scalar(r#"SELECT "body" FROM "Message" WHERE "id" = 'm1'"#).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(body, "evidence");
    moderation::legal::lift_hold(&ctx.p, &admin.id, "h1", Some("done")).await.unwrap();
    identity::account_deletion::complete_deferred_erasures(&ctx.p).await.unwrap();
    assert_eq!(ctx.count("Message", "").await, 0);
    assert_eq!(ctx.count("User", &format!(r#""id" = '{}' AND "erasureDeferredAt" IS NULL"#, buyer.id)).await, 1);
    assert_eq!(ctx.user_by_id(&buyer.id).await.email, format!("deleted-{}@deleted.invalid", buyer.id));
}

/// The OTHER party is held: the conversation and all its messages stay; what no hold covers is erased.
#[tokio::test]
async fn a_conversation_with_a_held_party_is_kept_whole() {
    let ctx = setup().await;
    let fan = ctx.member("ivy", None).await;
    let held = ctx.member("jon", None).await;
    let free = ctx.member("kim", None).await;
    for (id, user, handle) in [("cr-jon", &held.id, "jon"), ("cr-kim", &free.id, "kim")] {
        ctx.exec(&format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('{id}', '{user}', '{handle}', '{handle}')"#)).await;
    }
    ctx.exec(&format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('with-held', '{0}', 'cr-jon'), ('with-free', '{0}', 'cr-kim')"#, fan.id)).await;
    ctx.exec(&format!(
        r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('a', 'with-held', '{0}', 'from the fan'), ('b', 'with-held', '{1}', 'from jon'), ('c', 'with-free', '{0}', 'not held')"#,
        fan.id, held.id
    ))
    .await;
    ctx.exec(&format!(r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason") VALUES ('h', 'USER', '{}', 'jon', 'r')"#, held.id)).await;
    assert!(delete_account(&ctx.p, &fan.id, None).await.unwrap());
    assert_eq!(ctx.count("Conversation", r#""id" = 'with-held'"#).await, 1);
    assert_eq!(ctx.count("Message", r#""conversationId" = 'with-held'"#).await, 2);
    assert_eq!(ctx.count("Conversation", r#""id" = 'with-free'"#).await, 0);
    assert_eq!(ctx.user_by_id(&fan.id).await.email, "ivy@test.local");
}

/// Held connection logs: the identity and the identity and age checks stay; a confidential hold: plain closure, journal says why.
#[tokio::test]
async fn held_connection_logs_keep_the_identity_and_a_confidential_hold_is_not_told() {
    let ctx = setup().await;
    let creator = ctx.member("lea", None).await;
    ctx.exec(&format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('cr-lea', '{}', 'lea', 'Lea')"#, creator.id)).await;
    ctx.exec(r#"INSERT INTO "KycSession" ("id", "creatorId", "provider", "externalId", "url", "status", "updatedAt") VALUES ('k', 'cr-lea', 'mock', 'k', 'https://kyc.test', 'APPROVED', now())"#).await;
    ctx.exec(&format!(r#"INSERT INTO "AgeCheckSession" ("id", "userId", "provider", "externalId", "url", "status", "updatedAt") VALUES ('a', '{}', 'mock', 'a', 'https://age.test', 'APPROVED', now())"#, creator.id)).await;
    ctx.exec(r#"INSERT INTO "Requisition" ("id", "authority", "reference", "receivedAt", "subject", "dataConcerned", "confidential", "updatedAt") VALUES ('rq', 'OFMIN', 'C-1', now(), 's', '', true, now())"#).await;
    ctx.exec(&format!(r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason", "requisitionId") VALUES ('h', 'CONNECTION_LOGS', '{}', 'l', 'r', 'rq')"#, creator.id)).await;
    // Deferred, but the member is not told (confidential).
    assert!(!delete_account(&ctx.p, &creator.id, None).await.unwrap());
    let u = ctx.user_by_id(&creator.id).await;
    assert_eq!(u.username, "lea");
    assert_eq!(ctx.count("Creator", r#""handle" = 'lea'"#).await, 1);
    assert_eq!(ctx.count("KycSession", "").await, 1);
    assert_eq!(ctx.count("AgeCheckSession", "").await, 1);
    assert_eq!(ctx.count("ModerationLog", r#""action" = 'DEFER_ERASURE' AND "note" LIKE '%confidential%'"#).await, 1);
}

/// The member's age checks are deleted here and erased at Didit; the credit they used stays spent (`ProviderUsage`).
#[tokio::test]
async fn erases_the_age_checks_here_and_at_didit() {
    use std::sync::{Arc, Mutex};
    let calls: Arc<Mutex<Vec<String>>> = Arc::default();
    let app = axum::Router::new()
        .route(
            "/v3/session/{id}/delete/",
            axum::routing::delete(|axum::extract::State(c): axum::extract::State<Arc<Mutex<Vec<String>>>>, axum::extract::Path(id): axum::extract::Path<String>| async move {
                c.lock().unwrap().push(id);
                axum::http::StatusCode::NO_CONTENT
            }),
        )
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let ctx = common::setup_with(
        common::settings()
            .with("AGE_VERIFICATION", "didit")
            .with("DIDIT_API_KEY", "key_test")
            .with("DIDIT_AGE_WORKFLOW_ID", "wf_age")
            .with("DIDIT_WEBHOOK_SECRET", "s")
            .with("DIDIT_API_URL", &url),
    )
    .await;
    let max = ctx.member("max", None).await;
    let other = ctx.member("zoe", None).await;
    for (id, user) in [("sess-1", &max.id), ("sess-2", &max.id), ("sess-3", &other.id)] {
        ctx.exec(&format!(r#"INSERT INTO "AgeCheckSession" ("id", "userId", "provider", "externalId", "url", "updatedAt") VALUES ('{id}', '{user}', 'didit', '{id}', 'https://age.test', now())"#)).await;
    }
    ctx.exec(r#"INSERT INTO "ProviderUsage" ("provider", "month", "spentCents", "sessions", "updatedAt") VALUES ('didit', '2026-12', 60, 3, now())"#).await;
    delete_account(&ctx.p, &max.id, None).await.unwrap();
    assert_eq!(ctx.count("AgeCheckSession", "").await, 1);
    let mut erased = calls.lock().unwrap().clone();
    erased.sort();
    assert_eq!(erased, ["sess-1", "sess-2"]);
    assert_eq!(ctx.count("ProviderUsage", r#""spentCents" = 60 AND "sessions" = 3"#).await, 1);
}
