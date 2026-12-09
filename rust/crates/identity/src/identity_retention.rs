//! Identity of closed accounts (`src/server/identity-retention.ts`, flag `retainDeletedIdentity`, off by default).
//!
//! With the flag on, the account deletion keeps what the member gave at sign-up (e-mail address, username, Google
//! identifier, creation date and, for a creator, handle and display name; never the password hash) in `RetainedIdentity`,
//! as JSON encrypted with AES-256-GCM (the model releases' `seal`) under `IDENTITY_RETENTION_KEY` (old keys in
//! `IDENTITY_RETENTION_KEYS_PREVIOUS`), bound to the key id and the user id: same table, same JSON, same authenticated data
//! as Node, so either server reads what the other wrote. Flag on but no usable key: the deletion goes on, nothing is kept,
//! and an `[identity-retention]` error line is logged (the journal_errors monitor check counts it). Read back only by
//! `npm run identity:reveal` (Node); purged `Period::RetainedIdentity` after `deletedAt` by the retention purge.

use catalog::release_crypto::{load_named_keyring, open, seal, Keyring};
use chrono::NaiveDateTime;
use platform::db::new_id;
use platform::{Flag, Platform, Result};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;

pub const KEY_NAME: &str = "IDENTITY_RETENTION_KEY";
pub const PREVIOUS_KEYS_NAME: &str = "IDENTITY_RETENTION_KEYS_PREVIOUS";

/// `identityRetentionKeyring()`.
pub fn identity_retention_keyring(p: &Platform) -> Keyring {
    load_named_keyring(&p.settings, KEY_NAME, PREVIOUS_KEYS_NAME)
}

/// A creator's public names, as they were before the deletion.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetainedCreator {
    pub handle: String,
    pub display_name: String,
}

/// `RetainedIdentityPayload`: what is kept, and nothing else. `created_at` is ISO 8601 (`toISOString`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetainedIdentityPayload {
    pub email: String,
    pub username: String,
    pub google_id: Option<String>,
    pub created_at: String,
    pub creator: Option<RetainedCreator>,
}

fn aad(key_id: &str, user_id: &str) -> Vec<u8> {
    ["onlycase-retained-identity-v1", key_id, user_id].join("\n").into_bytes()
}

/// `encryptIdentity`: `(keyId, ciphertext)` under the current key; `None` without one.
pub fn encrypt_identity(payload: &RetainedIdentityPayload, user_id: &str, keyring: &Keyring) -> Option<(String, Vec<u8>)> {
    let key = keyring.current.as_ref()?;
    let json = serde_json::to_vec(payload).expect("payload serializes");
    Some((key.id.clone(), seal(key.key(), &json, &aad(&key.id, user_id))))
}

/// `decryptIdentity`: `None` when the key is unknown or anything fails to authenticate.
pub fn decrypt_identity(user_id: &str, key_id: &str, ciphertext: &[u8], keyring: &Keyring) -> Option<RetainedIdentityPayload> {
    let key = keyring.get(key_id)?;
    serde_json::from_slice(&open(key.key(), ciphertext, &aad(key_id, user_id)).ok()?).ok()
}

/// What the deletion writes in its transaction ([`insert`]).
pub struct Sealed {
    key_id: String,
    ciphertext: Vec<u8>,
}

/// `retainedIdentityRow` (first half): with the flag on, the user row read before the pseudonymisation, encrypted.
/// `None` when the flag is off, or when no key is usable (then the error is logged and the deletion goes on).
pub async fn prepare(p: &Platform, user_id: &str) -> Result<Option<Sealed>> {
    if !p.flags.is_enabled(Flag::RetainDeletedIdentity).await? {
        return Ok(None);
    }
    let keyring = identity_retention_keyring(p);
    if keyring.current.is_none() {
        let problem = keyring.problem.as_deref().unwrap_or("IDENTITY_RETENTION_KEY is not set");
        eprintln!("[identity-retention] {problem}: account {user_id} was erased without its identity being retained (flag retainDeletedIdentity is on).");
        return Ok(None);
    }
    let (email, username, google_id, created_at, handle, display_name): (String, String, Option<String>, NaiveDateTime, Option<String>, Option<String>) = sqlx::query_as(
        r#"SELECT u."email", u."username", u."googleId", u."createdAt", c."handle", c."displayName" FROM "User" u LEFT JOIN "Creator" c ON c."userId" = u."id" WHERE u."id" = $1"#,
    )
    .bind(user_id)
    .fetch_one(&p.pool)
    .await?;
    let creator = match (handle, display_name) {
        (Some(handle), Some(display_name)) => Some(RetainedCreator { handle, display_name }),
        _ => None,
    };
    let payload = RetainedIdentityPayload { email, username, google_id, created_at: created_at.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(), creator };
    Ok(encrypt_identity(&payload, user_id, &keyring).map(|(key_id, ciphertext)| Sealed { key_id, ciphertext }))
}

/// `retainedIdentityRow` (second half): the row, written in the deletion's transaction.
pub async fn insert(conn: &mut PgConnection, user_id: &str, sealed: &Sealed, deleted_at: NaiveDateTime) -> Result<()> {
    sqlx::query(r#"INSERT INTO "RetainedIdentity" ("id", "userId", "deletedAt", "keyId", "ciphertext") VALUES ($1, $2, $3, $4, $5)"#)
        .bind(new_id())
        .bind(user_id)
        .bind(deleted_at)
        .bind(&sealed.key_id)
        .bind(&sealed.ciphertext)
        .execute(conn)
        .await?;
    Ok(())
}

/// `reportIdentityRetentionKey`: flag on but the key missing or invalid (or a previous key malformed), one
/// `[identity-retention]` error line each, never key material. Nothing while the flag is off. At start-up and every hour.
pub async fn report_identity_retention_key(p: &Platform) -> Result<Vec<String>> {
    if !p.flags.is_enabled(Flag::RetainDeletedIdentity).await? {
        return Ok(Vec::new());
    }
    let keyring = identity_retention_keyring(p);
    let mut lines = Vec::new();
    if let Some(problem) = &keyring.problem {
        lines.push(format!("flag retainDeletedIdentity is on but {problem}: closed accounts are erased without their identity being retained."));
    }
    if !keyring.skipped.is_empty() {
        let at: Vec<String> = keyring.skipped.iter().map(|i| i.to_string()).collect();
        lines.push(format!("{PREVIOUS_KEYS_NAME} entry {} ignored (malformed or weak key).", at.join(", ")));
    }
    for l in &lines {
        eprintln!("[identity-retention] {l}");
    }
    Ok(lines)
}

