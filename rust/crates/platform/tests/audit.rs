//! # Feature: the moderation journal
//!
//! Every admin action (and the automatic ones) is written to `ModerationLog`: who (or nobody for "auto"), what, on
//! which target, the target's label at the time, and an optional note. The note is trimmed and cut at 300 characters;
//! an empty note is no note.
//!
//! ## What is tested
//! `audit::log` (src/audit.rs), the `log()` of `src/server/moderation.ts`.
//!
//! ## How
//! Entries written on a real database and read back in SQL.

mod common;

use common::platform;
use platform::audit::{log, MAX_NOTE};
use platform::Settings;
use test_support::{create_fan, now};

type Row = (Option<String>, String, String, String, String, Option<String>);

async fn rows(pool: &sqlx::PgPool) -> Vec<Row> {
    sqlx::query_as(r#"SELECT "adminId", "action"::text, "targetType", "targetId", "targetLabel", "note" FROM "ModerationLog" ORDER BY "targetId""#)
        .fetch_all(pool)
        .await
        .unwrap()
}

/// An entry keeps the admin, action, target and label; notes are trimmed, cut at 300 UTF-16 units, empty = null; an
/// automatic action has no admin.
#[tokio::test]
async fn entries_keep_their_fields_and_normalise_the_note() {
    let (db, p) = platform(Settings::development()).await;
    let admin = create_fan(&db.pool, "admin@test.local", "admin").await;
    let mut conn = db.pool.acquire().await.unwrap();
    let long = format!("  {}😀tail", "x".repeat(MAX_NOTE - 1));
    log(&mut conn, Some(&admin), "HIDE_PHOTO", "photo", "1", "Sunset", Some("  too explicit  "), p.now()).await.unwrap();
    log(&mut conn, Some(&admin), "BAN_USER", "user", "2", "bob", Some("   "), now()).await.unwrap();
    log(&mut conn, None, "HIDE_PHOTO", "photo", "3", "Pool", None, now()).await.unwrap();
    log(&mut conn, Some(&admin), "SUSPEND_SERIES", "series", "4", "Golden Hour", Some(&long), now()).await.unwrap();
    let r = rows(&db.pool).await;
    assert_eq!(r[0], (Some(admin.clone()), "HIDE_PHOTO".into(), "photo".into(), "1".into(), "Sunset".into(), Some("too explicit".into())));
    assert_eq!(r[1].5, None);
    assert_eq!((r[2].0.clone(), r[2].5.clone()), (None, None));
    assert_eq!(r[3].5.as_deref(), Some("x".repeat(MAX_NOTE - 1).as_str()), "the emoji would straddle the limit: cut before it");
}

/// An action that is not a `ModerationActionType` is refused by the database.
#[tokio::test]
async fn unknown_actions_are_refused() {
    let (db, p) = platform(Settings::development()).await;
    let mut conn = db.pool.acquire().await.unwrap();
    assert!(log(&mut conn, None, "NOT_AN_ACTION", "photo", "1", "x", None, p.now()).await.is_err());
}
