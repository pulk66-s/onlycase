//! # Feature: kill switches (feature flags)
//!
//! Admins switch features on and off live. The flags of `src/lib/flags.ts` (but `jurisdictions`, not ported yet) are on by default (but `ageGate`, `mcp`, `retentionPurge`, `onboardingTips`, `privateMedia`, `combat`, `shardsOnDecraftOnly`, `lang_es`, `modelReleases`, `clientErrors`, `storageQuota`, `twoFactor`, `loginAlerts`, `subscriptionCancellation`, `excludeHiddenFromDraws`, `dsa`, `retainDeletedIdentity`, `newsletter`, `discord`, `discordGame` and `discordCases`); a row of
//! `FeatureFlag` overrides the default; unknown rows are ignored. The state is cached 3 seconds per instance. Switching
//! a flag is journaled (`TOGGLE_FLAG`, label of the flag, note on/off) only when it really changes, and takes effect at
//! once on this instance. Buying, crafting… require a verified age unless the `ageVerification` flag is off.
//!
//! ## What is tested
//! `Flag` metadata, `Flags::{state, state_json, is_enabled, require, assert_age_verified(_with), set, list, reset}`
//! (src/flags.rs).
//!
//! ## How
//! A real database; flags written in SQL or through `set`; the journal read back in SQL.

mod common;

use common::platform;
use platform::{ErrorCode, Flag, Settings};
use test_support::now;

/// The flags of TypeScript (but `jurisdictions`, not ported yet), in the same order, all on by default but `ageGate`, `mcp`, `retentionPurge`, `onboardingTips`, `privateMedia`, `combat`, `shardsOnDecraftOnly`, `lang_es`, `modelReleases`, `clientErrors`, `storageQuota`, `twoFactor`, `loginAlerts`, `subscriptionCancellation`, `excludeHiddenFromDraws`, `dsa`, `retainDeletedIdentity`, `newsletter`, `discord`, `discordGame` and `discordCases`, with their labels; `from_key` knows only them.
#[test]
fn the_flags_are_those_of_typescript() {
    let keys: Vec<&str> = Flag::ALL.iter().map(|f| f.key()).collect();
    assert_eq!(keys, vec![
        "signups", "beta", "feedback", "featureRequests", "betaScore", "quests", "purchases", "craft", "decraft", "messaging",
        "studio", "ageVerification", "kycVerification", "trading", "referrals", "streaks", "foils", "ageGate", "mcp",
        "retentionPurge", "onboardingTips", "privateMedia", "combat", "shardsOnDecraftOnly", "lang_es", "modelReleases", "clientErrors",
        "storageQuota", "twoFactor", "loginAlerts", "subscriptionCancellation", "excludeHiddenFromDraws", "dsa", "retainDeletedIdentity", "newsletter", "discord", "discordGame", "discordCases",
    ]);
    assert!(Flag::ALL.iter().all(|f| f.default_enabled() == !matches!(f, Flag::AgeGate | Flag::Mcp | Flag::RetentionPurge | Flag::OnboardingTips | Flag::PrivateMedia | Flag::Combat | Flag::ShardsOnDecraftOnly | Flag::LangEs | Flag::ModelReleases | Flag::ClientErrors | Flag::StorageQuota | Flag::TwoFactor | Flag::LoginAlerts | Flag::SubscriptionCancellation | Flag::ExcludeHiddenFromDraws | Flag::Dsa | Flag::RetainDeletedIdentity | Flag::Newsletter | Flag::Discord | Flag::DiscordGame | Flag::DiscordCases)));
    assert_eq!(Flag::Purchases.label(), "Case openings");
    assert!(Flag::Decraft.description().starts_with("Turning spare copies"));
    assert_eq!(Flag::from_key("craft"), Some(Flag::Craft));
    assert_eq!(Flag::from_key("nope"), None);
}

/// With an empty table everything is on; a row switches its flag off; an unknown row is ignored; `state_json` is the
/// `GET /api/flags` object.
#[tokio::test]
async fn rows_override_the_defaults() {
    let (db, p) = platform(Settings::development()).await;
    assert!(p.flags.state().await.unwrap().iter().all(|(f, on)| *on == !matches!(f, Flag::AgeGate | Flag::Mcp | Flag::RetentionPurge | Flag::OnboardingTips | Flag::PrivateMedia | Flag::Combat | Flag::ShardsOnDecraftOnly | Flag::LangEs | Flag::ModelReleases | Flag::ClientErrors | Flag::StorageQuota | Flag::TwoFactor | Flag::LoginAlerts | Flag::SubscriptionCancellation | Flag::ExcludeHiddenFromDraws | Flag::Dsa | Flag::RetainDeletedIdentity | Flag::Newsletter | Flag::Discord | Flag::DiscordGame | Flag::DiscordCases)));
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('craft', false, now()), ('ghost', false, now())"#).execute(&db.pool).await.unwrap();
    p.flags.reset();
    assert!(!p.flags.is_enabled(Flag::Craft).await.unwrap());
    assert!(p.flags.is_enabled(Flag::Decraft).await.unwrap());
    let json = p.flags.state_json().await.unwrap();
    assert_eq!(json.as_object().unwrap().len(), 38);
    assert_eq!((json["craft"].clone(), json["decraft"].clone()), (serde_json::json!(false), serde_json::json!(true)));
    assert!(json.get("ghost").is_none());
}

/// A change made by another instance shows up only after the cache (3 s) or a reset.
#[tokio::test]
async fn the_state_is_cached_until_reset() {
    let (db, p) = platform(Settings::development()).await;
    assert!(p.flags.is_enabled(Flag::Trading).await.unwrap());
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('trading', false, now())"#).execute(&db.pool).await.unwrap();
    assert!(p.flags.is_enabled(Flag::Trading).await.unwrap(), "still cached");
    p.flags.reset();
    assert!(!p.flags.is_enabled(Flag::Trading).await.unwrap());
}

/// A feature that is on passes `require`; switched off, it is refused with 503 FEATURE_DISABLED "This feature is
/// temporarily unavailable.".
#[tokio::test]
async fn require_refuses_a_switched_off_feature() {
    let (db, p) = platform(Settings::development()).await;
    assert!(p.flags.require(Flag::Messaging).await.is_ok());
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('messaging', false, now())"#).execute(&db.pool).await.unwrap();
    p.flags.reset();
    let e = p.flags.require(Flag::Messaging).await.unwrap_err();
    assert_eq!((e.code(), e.message().as_str()), (Some(ErrorCode::FEATURE_DISABLED), "This feature is temporarily unavailable."));
    assert_eq!(ErrorCode::FEATURE_DISABLED.status(), 503);
}

/// No verified age: AGE_NOT_VERIFIED (the code as message, or the given one); a verified age, or the flag off: accepted.
#[tokio::test]
async fn age_verification_depends_on_its_flag() {
    let (db, p) = platform(Settings::development()).await;
    assert_eq!(p.flags.assert_age_verified(None).await.unwrap_err().message(), "AGE_NOT_VERIFIED");
    assert_eq!(p.flags.assert_age_verified_with(None, Some("Verify your age first.")).await.unwrap_err().message(), "Verify your age first.");
    assert!(p.flags.assert_age_verified(Some(now())).await.is_ok());
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('ageVerification', false, now())"#).execute(&db.pool).await.unwrap();
    p.flags.reset();
    assert!(p.flags.assert_age_verified(None).await.is_ok());
}

async fn journal(pool: &sqlx::PgPool) -> Vec<(Option<String>, String, String, String, String, Option<String>)> {
    sqlx::query_as(r#"SELECT "adminId", "action"::text, "targetType", "targetId", "targetLabel", "note" FROM "ModerationLog" ORDER BY "createdAt", "note""#)
        .fetch_all(pool)
        .await
        .unwrap()
}

/// Switching off then on journals both changes (TOGGLE_FLAG, flag, key, label, off/on); setting the same value again,
/// or the default value on an empty table, journals nothing but still writes the row. The change is visible at once.
#[tokio::test]
async fn set_journals_only_real_changes() {
    let (db, p) = platform(Settings::development()).await;
    let admin = test_support::create_fan(&db.pool, "admin@test.local", "admin").await;
    p.flags.set(&admin, Flag::Craft, true, now()).await.unwrap();
    assert!(journal(&db.pool).await.is_empty());
    let rows: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "FeatureFlag""#).fetch_one(&db.pool).await.unwrap();
    assert_eq!(rows, 1);
    assert!(p.flags.is_enabled(Flag::Craft).await.unwrap());

    p.clock.set(now());
    p.flags.set(&admin, Flag::Craft, false, p.now()).await.unwrap();
    assert!(!p.flags.is_enabled(Flag::Craft).await.unwrap(), "visible at once");
    p.flags.set(&admin, Flag::Craft, false, p.now()).await.unwrap();
    p.flags.set(&admin, Flag::Craft, true, p.now() + chrono::Duration::seconds(1)).await.unwrap();
    let j = journal(&db.pool).await;
    let expected = |note: &str| (Some(admin.clone()), "TOGGLE_FLAG".to_string(), "flag".to_string(), "craft".to_string(), "Crafting".to_string(), Some(note.to_string()));
    assert_eq!(j, vec![expected("off"), expected("on")]);
}

/// The admin listing gives every flag with its label, description, state and default.
#[tokio::test]
async fn list_gives_the_admin_listing() {
    let (db, p) = platform(Settings::development()).await;
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('streaks', false, now())"#).execute(&db.pool).await.unwrap();
    let list = p.flags.list().await.unwrap();
    assert_eq!(list.len(), 38);
    let streaks = list.iter().find(|f| f.key == "streaks").unwrap();
    assert_eq!((streaks.label, streaks.enabled, streaks.default), ("Streaks", false, true));
    let json = serde_json::to_value(streaks).unwrap();
    assert_eq!(json.as_object().unwrap().keys().cloned().collect::<Vec<_>>(), vec!["default", "description", "enabled", "key", "label"]);
}
