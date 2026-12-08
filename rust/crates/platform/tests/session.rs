//! # Feature: sessions
//!
//! Signing in opens a 30-day session: a random token goes in the `oc_session` cookie, only its SHA-256 is stored, so
//! reading the database is not enough to sign in as someone. An expired session is deleted the first time it is seen.
//!
//! ## What is tested
//! `sha256`, `new_token`, `same_secret`, `create_session`, `find_session_user`, `delete_session` (src/session.rs).
//!
//! ## How
//! A real database; the clock is frozen to create sessions and moved past their expiry.

mod common;

use common::platform;
use platform::session::{create_session, delete_session, find_session_user, new_token, same_secret, sha256, SESSION_DAYS};
use platform::Settings;
use test_support::{create_fan, now};

/// SHA-256 in lowercase hexadecimal; tokens are 32 random bytes in base64url without padding (43 characters).
#[test]
fn hashes_and_tokens_have_the_node_format() {
    assert_eq!(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    let (a, b) = (new_token(), new_token());
    assert_eq!(a.len(), 43);
    assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    assert_ne!(a, b);
}

/// A new session expires in 30 days, stores only the hash of its token, and finds its user.
#[tokio::test]
async fn a_session_stores_the_token_hash_and_finds_its_user() {
    let (db, p) = platform(Settings::development()).await;
    let user = create_fan(&db.pool, "fan@test.local", "fan").await;
    p.clock.set(now());
    let (token, expires_at) = create_session(&p, &user).await.unwrap();
    assert_eq!(expires_at, p.now() + chrono::Duration::days(SESSION_DAYS));
    let stored: String = sqlx::query_scalar(r#"SELECT "tokenHash" FROM "Session""#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(stored, sha256(&token));
    let found = find_session_user(&p, &token).await.unwrap().unwrap();
    assert_eq!((found.id, found.email), (user, "fan@test.local".to_string()));
    assert!(find_session_user(&p, "unknown").await.unwrap().is_none());
}

/// Once its expiry has passed (it is the limit itself that counts), the session no longer signs in and its row is deleted.
#[tokio::test]
async fn an_expired_session_is_deleted_when_seen() {
    let (db, p) = platform(Settings::development()).await;
    let user = create_fan(&db.pool, "fan@test.local", "fan").await;
    p.clock.set(now());
    let (token, expires_at) = create_session(&p, &user).await.unwrap();
    p.clock.set(expires_at);
    assert!(find_session_user(&p, &token).await.unwrap().is_none());
    let left: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "Session""#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(left, 0);
}

/// Signing out deletes the session of that token only.
#[tokio::test]
async fn delete_session_removes_only_that_session() {
    let (db, p) = platform(Settings::development()).await;
    let user = create_fan(&db.pool, "fan@test.local", "fan").await;
    let (a, _) = create_session(&p, &user).await.unwrap();
    let (b, _) = create_session(&p, &user).await.unwrap();
    delete_session(&p, &a).await.unwrap();
    assert!(find_session_user(&p, &a).await.unwrap().is_none());
    assert!(find_session_user(&p, &b).await.unwrap().is_some());
    delete_session(&p, "unknown").await.unwrap();
}

/// `sameSecret`: equal secrets only, different lengths refused (the comparison itself is constant-time, `subtle`).
#[test]
fn secrets_are_compared_like_same_secret() {
    assert!(same_secret("abc", "abc"));
    assert!(!same_secret("abc", "abd"));
    assert!(!same_secret("abc", "abcd"));
    assert!(same_secret("", ""));
    assert!(same_secret("é", "é"));
}
