//! # Feature: keeping the identity of closed accounts (flag `retainDeletedIdentity`, off by default)
//!
//! With the flag on, erasing an account first keeps what the member gave at sign-up (e-mail address, username, Google
//! identifier, creation date, a creator's handle and display name), encrypted with `IDENTITY_RETENTION_KEY`, in
//! `RetainedIdentity`, at closure (whether or not a legal hold defers the erasure); the account is pseudonymised as before. Flag on without a usable
//! key: the account is still erased and nothing is kept. Flag off: nothing changes.
//!
//! ## What is tested
//! `account_deletion::delete_account` with `identity_retention::{prepare, insert, decrypt_identity,
//! report_identity_retention_key}` — the tests of `src/server/identity-retention.test.ts` (the CLI that reads a row back
//! exists in Node only).
//!
//! ## How
//! A member (and a creator) built like `account_deletion.rs`; a test key in the settings; the row read back in SQL and
//! decrypted.

mod common;

use base64::Engine;
use catalog::release_crypto::{load_named_keyring, Keyring};
use common::{settings, setup_with, Ctx};
use identity::account_deletion::delete_account;
use identity::identity_retention::{
    decrypt_identity, encrypt_identity, identity_retention_keyring, report_identity_retention_key, RetainedCreator, RetainedIdentityPayload, KEY_NAME,
    PREVIOUS_KEYS_NAME,
};
use platform::Settings;

/// Test key only (random, never used anywhere else).
const KEY: &str = "Zk3v9QpL2mX8rT4wB6nH1cY7dF0sJ5gA3eK9uV2iO8Q=";
/// Sealed by the TypeScript `encryptIdentity` (src/server/identity-retention.ts) with [`KEY`], for user "u1".
const TS_SEALED: &str = "3ace5afa9278a622:PSynNrr4Gc7VeYdcAVyFF49m2TyWbPR47AsiZzjmdJBQJgJ9X7lJNiJLRdTZbWLovmpT3kl+QUyvuv3JuGH8te/n5g/zD8QH7P2opmrnjgKWx89BAQOrAdjI+qft0GTZECRMzOF+xmZrnu83Gh4JvAqzk0fN4Ck4mkoaVGJGOggu/0qPdlY1dKMw8C0XmuTH8Tq3Cf+CUzrvdzOc8A==";

fn keyring() -> Keyring {
    load_named_keyring(&Settings::development().with(KEY_NAME, KEY), KEY_NAME, PREVIOUS_KEYS_NAME)
}

/// Rust reads byte for byte what Node wrote (same JSON, same authenticated data); bound to the user id.
#[test]
fn reads_what_node_wrote() {
    let (key_id, b64) = TS_SEALED.split_once(':').unwrap();
    let ct = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
    let payload = decrypt_identity("u1", key_id, &ct, &keyring()).unwrap();
    assert_eq!(
        payload,
        RetainedIdentityPayload {
            email: "a@b.c".into(),
            username: "a".into(),
            google_id: Some("g".into()),
            created_at: "2026-01-02T03:04:05.678Z".into(),
            creator: Some(RetainedCreator { handle: "h".into(), display_name: "H".into() }),
        }
    );
    assert!(decrypt_identity("u2", key_id, &ct, &keyring()).is_none());
}

/// Round trip; another user id or key id fails; no key, nothing encrypted.
#[test]
fn round_trip_bound_to_the_user_and_the_key() {
    let k = keyring();
    let payload = RetainedIdentityPayload { email: "x@y.z".into(), username: "x".into(), google_id: None, created_at: "2026-01-02T03:04:05.678Z".into(), creator: None };
    let (key_id, ct) = encrypt_identity(&payload, "u1", &k).unwrap();
    assert_eq!(decrypt_identity("u1", &key_id, &ct, &k), Some(payload.clone()));
    assert!(decrypt_identity("u2", &key_id, &ct, &k).is_none());
    assert!(decrypt_identity("u1", "0000000000000000", &ct, &k).is_none());
    let empty = load_named_keyring(&Settings::development(), KEY_NAME, PREVIOUS_KEYS_NAME);
    assert!(encrypt_identity(&payload, "u1", &empty).is_none());
    assert_eq!(empty.problem.as_deref(), Some("IDENTITY_RETENTION_KEY is not set"));
}

async fn ctx(key: Option<&str>, flag: bool) -> Ctx {
    let s = match key {
        Some(k) => settings().with(KEY_NAME, k),
        None => settings(),
    };
    let ctx = setup_with(s).await;
    ctx.set_flag("retainDeletedIdentity", flag).await;
    ctx
}

async fn assert_pseudonymised(ctx: &Ctx, id: &str) {
    let after = ctx.user_by_id(id).await;
    assert_eq!(after.email, format!("deleted-{id}@deleted.invalid"));
    assert_eq!(after.username, format!("deleted-{id}"));
    assert_eq!((after.password_hash, after.google_id), (None, None));
    assert!(after.deleted_at.is_some());
}

/// Flag off (the default): nothing is kept, even with a key; the erasure is unchanged.
#[tokio::test]
async fn flag_off_keeps_nothing() {
    let ctx = ctx(Some(KEY), false).await;
    let u = ctx.member("ann", None).await;
    delete_account(&ctx.p, &u.id, None).await.unwrap();
    assert_pseudonymised(&ctx, &u.id).await;
    assert_eq!(ctx.count("RetainedIdentity", "true").await, 0);
    assert!(report_identity_retention_key(&ctx.p).await.unwrap().is_empty());
}

/// Flag on: one row, written with the deletion's date, decrypting to what the account was before the pseudonymisation.
#[tokio::test]
async fn flag_on_keeps_the_sign_up_identity_encrypted() {
    let ctx = ctx(Some(KEY), true).await;
    let u = ctx.member("ann", None).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "googleId" = 'g-ann' WHERE "id" = '{}'"#, u.id)).await;
    let created: chrono::NaiveDateTime = sqlx::query_scalar(r#"SELECT "createdAt" FROM "User" WHERE "id" = $1"#).bind(&u.id).fetch_one(ctx.pool()).await.unwrap();
    delete_account(&ctx.p, &u.id, None).await.unwrap();
    assert_pseudonymised(&ctx, &u.id).await;

    let (key_id, ciphertext, deleted_at): (String, Vec<u8>, chrono::NaiveDateTime) =
        sqlx::query_as(r#"SELECT "keyId", "ciphertext", "deletedAt" FROM "RetainedIdentity" WHERE "userId" = $1"#).bind(&u.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(Some(deleted_at), ctx.user_by_id(&u.id).await.deleted_at);
    let keyring = identity_retention_keyring(&ctx.p);
    assert_eq!(Some(key_id.as_str()), keyring.current.as_ref().map(|k| k.id.as_str()));
    assert!(!String::from_utf8_lossy(&ciphertext).contains("ann"));
    let payload = decrypt_identity(&u.id, &key_id, &ciphertext, &keyring).unwrap();
    assert_eq!((payload.email.as_str(), payload.username.as_str(), payload.google_id.as_deref(), payload.creator), ("ann@test.local", "ann", Some("g-ann"), None));
    assert_eq!(payload.created_at, created.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string());
    assert!(report_identity_retention_key(&ctx.p).await.unwrap().is_empty());
}

/// A creator's handle and display name are kept as they were before the deletion.
#[tokio::test]
async fn flag_on_keeps_a_creators_names() {
    let ctx = ctx(Some(KEY), true).await;
    let u = ctx.member("cat", None).await;
    ctx.exec(&format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('cr-cat', '{}', 'cat-photos', 'Cat Photos')"#, u.id)).await;
    delete_account(&ctx.p, &u.id, None).await.unwrap();
    let (key_id, ciphertext): (String, Vec<u8>) =
        sqlx::query_as(r#"SELECT "keyId", "ciphertext" FROM "RetainedIdentity" WHERE "userId" = $1"#).bind(&u.id).fetch_one(ctx.pool()).await.unwrap();
    let payload = decrypt_identity(&u.id, &key_id, &ciphertext, &identity_retention_keyring(&ctx.p)).unwrap();
    assert_eq!(payload.creator, Some(RetainedCreator { handle: "cat-photos".into(), display_name: "Cat Photos".into() }));
}

/// Flag on without a usable key: the account is erased all the same, nothing is kept, and the key check says why.
#[tokio::test]
async fn flag_on_without_a_key_still_erases_and_keeps_nothing() {
    for key in [None, Some("not-a-key")] {
        let ctx = ctx(key, true).await;
        let u = ctx.member("ann", None).await;
        delete_account(&ctx.p, &u.id, None).await.unwrap();
        assert_pseudonymised(&ctx, &u.id).await;
        assert_eq!(ctx.count("RetainedIdentity", "true").await, 0);
        let lines = report_identity_retention_key(&ctx.p).await.unwrap();
        assert_eq!(lines.len(), 1);
        assert!(lines[0].starts_with("flag retainDeletedIdentity is on but IDENTITY_RETENTION_KEY "), "{}", lines[0]);
    }
}

/// Under a legal hold on the account: the erasure is still deferred (the identity stays on the account), and the row is
/// written at closure all the same, read before the Google link was cleared.
#[tokio::test]
async fn flag_on_under_a_legal_hold_the_erasure_is_still_deferred() {
    let ctx = ctx(Some(KEY), true).await;
    let u = ctx.member("ann", None).await;
    ctx.exec(&format!(r#"UPDATE "User" SET "googleId" = 'g-ann' WHERE "id" = '{}'"#, u.id)).await;
    ctx.exec(&format!(r#"INSERT INTO "LegalHold" ("id", "entityType", "entityId", "label", "reason") VALUES ('h1', 'USER', '{}', 'ann', 'Requisition PV-7')"#, u.id)).await;
    assert!(delete_account(&ctx.p, &u.id, None).await.unwrap());
    let after = ctx.user_by_id(&u.id).await;
    assert_eq!((after.email.as_str(), after.username.as_str(), after.google_id), ("ann@test.local", "ann", None));
    assert!(after.deleted_at.is_some());
    let (key_id, ciphertext, deleted_at): (String, Vec<u8>, chrono::NaiveDateTime) =
        sqlx::query_as(r#"SELECT "keyId", "ciphertext", "deletedAt" FROM "RetainedIdentity" WHERE "userId" = $1"#).bind(&u.id).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!(Some(deleted_at), after.deleted_at);
    let payload = decrypt_identity(&u.id, &key_id, &ciphertext, &identity_retention_keyring(&ctx.p)).unwrap();
    assert_eq!(payload.google_id.as_deref(), Some("g-ann"));
}
