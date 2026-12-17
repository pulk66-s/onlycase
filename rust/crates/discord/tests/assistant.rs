//! # Feature: the assistant's tools (rust/crates/discord/src/assistant/claude.rs)
//!
//! What Claude may read while answering: the asker's own linked account (what is missing for the Member role, the roles
//! due), their beta quests, the site's status. Never in a public channel, quests only while they are in service.
//!
//! ## How
//! A real database per test; the tools are run directly (no call to Claude: the API key is a dummy).

use std::sync::Arc;

use discord::assistant::claude::{flag_state, Assistant, HEALTH_KEY};
use discord::assistant::prompt::Place;
use discord::config::Config;
use discord::health::Health;
use discord::store;
use platform::{Flag, Platform, Settings};
use test_support::{create_fan, now, TestDb};

fn config() -> Arc<Config> {
    let s = Settings::from_vars([("APP_URL", "https://onlycase.fr"), ("DISCORD_LINK_SECRET", "x".repeat(32).as_str())]);
    Arc::new(Config::from_settings(&s).unwrap())
}

async fn setup() -> (TestDb, Arc<Platform>, Assistant) {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let db = TestDb::new().await;
    let p = Arc::new(Platform::for_tests(db.pool.clone(), Settings::development()));
    let a = Assistant::new("sk-ant-test", "claude-opus-5-5", p.clone(), config()).unwrap();
    (db, p, a)
}

const PRIVATE: Place = Place::Command;

#[tokio::test]
async fn the_account_only_in_private_and_only_ones_own() {
    let (_db, p, a) = setup().await;
    let flags = flag_state(&p).await.unwrap();
    let id = create_fan(&p.pool, "z@x.test", "zoe").await;
    store::link(&p, &id, "555", "zoe#1").await.unwrap();
    let linked = store::linked_by_discord(&p, "555").await.unwrap().unwrap();

    // In public: refused, whoever asks.
    let public = Place::Channel { name: "general".into() };
    let err = a.tool("my_account", &public, Some(&linked), &flags).await.unwrap_err();
    assert!(err.contains("/ask"));
    assert!(a.tool("my_quests", &public, Some(&linked), &flags).await.is_err());

    // Not linked: how to link.
    let v = a.tool("my_account", &PRIVATE, None, &flags).await.unwrap();
    assert_eq!(v["linked"], false);

    // The fan never ticked the adult box: that is what is missing, and no role is due.
    let v = a.tool("my_account", &PRIVATE, Some(&linked), &flags).await.unwrap();
    assert_eq!(v["onlycase_username"], "zoe");
    let missing = v["missing_for_member_role"].as_array().unwrap();
    assert_eq!(missing.len(), 1);
    assert!(missing[0].as_str().unwrap().contains("18 or older"));
    assert!(v["roles_due_on_discord"].as_array().unwrap().is_empty());

    // Box ticked: Member, plus the beta level.
    sqlx::query(r#"UPDATE "User" SET "adultDeclaredAt" = now() WHERE "id" = $1"#).bind(&id).execute(&p.pool).await.unwrap();
    let linked = store::linked_by_discord(&p, "555").await.unwrap().unwrap();
    let v = a.tool("my_account", &PRIVATE, Some(&linked), &flags).await.unwrap();
    assert!(v["missing_for_member_role"].as_array().unwrap().is_empty());
    let roles: Vec<&str> = v["roles_due_on_discord"].as_array().unwrap().iter().map(|r| r.as_str().unwrap()).collect();
    assert!(roles.contains(&"OnlyCase · Member"), "{roles:?}");
}

#[tokio::test]
async fn quests_follow_their_flag() {
    let (_db, p, a) = setup().await;
    let id = create_fan(&p.pool, "q@x.test", "quentin").await;
    store::link(&p, &id, "777", "q#1").await.unwrap();
    let linked = store::linked_by_discord(&p, "777").await.unwrap().unwrap();

    let flags = flag_state(&p).await.unwrap();
    let v = a.tool("my_quests", &PRIVATE, Some(&linked), &flags).await.unwrap();
    assert_eq!(v["points"], 0);
    assert!(!v["daily"].as_array().unwrap().is_empty());
    assert!(v["daily"][0]["progress"].as_str().unwrap().contains('/'));

    p.flags.set(&id, Flag::Quests, false, now()).await.unwrap();
    let flags = flag_state(&p).await.unwrap();
    assert!(a.tool("my_quests", &PRIVATE, Some(&linked), &flags).await.unwrap_err().contains("not live"));
    // Not linked, quests on: link first.
    p.flags.set(&id, Flag::Quests, true, now()).await.unwrap();
    let flags = flag_state(&p).await.unwrap();
    assert!(a.tool("my_quests", &PRIVATE, None, &flags).await.unwrap_err().contains("/link"));
}

#[tokio::test]
async fn site_status_and_unknown_tools() {
    let (_db, p, a) = setup().await;
    let flags = flag_state(&p).await.unwrap();
    let public = Place::Channel { name: "general".into() };
    assert_eq!(a.tool("site_status", &public, None, &flags).await.unwrap()["up"], true);
    store::put_state(&p, HEALTH_KEY, &Health { incident_since: Some(1_800_000_000), fails: 3, oks: 0, first_fail_at: Some(1_800_000_000) }).await.unwrap();
    let v = a.tool("site_status", &public, None, &flags).await.unwrap();
    assert_eq!(v["up"], false);
    assert_eq!(v["down_since"], "<t:1800000000:R>");
    assert!(a.tool("acheter", &PRIVATE, None, &flags).await.is_err());
}

#[tokio::test]
async fn the_guide_follows_the_flags_of_the_database() {
    let (_db, p, _a) = setup().await;
    let admin = create_fan(&p.pool, "admin@x.test", "admin").await;
    let flags = flag_state(&p).await.unwrap();
    // Defaults: trading on, discordAssistant off.
    assert_eq!(flags.get("trading"), Some(&true));
    assert_eq!(flags.get("discordAssistant"), Some(&false));
    p.flags.set(&admin, Flag::Trading, false, now()).await.unwrap();
    assert_eq!(flag_state(&p).await.unwrap().get("trading"), Some(&false));
}
