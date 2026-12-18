//! # Feature: the member's profile, limits and settings
//!
//! The profile shows the account, its spending state (weekly spent, limit, a raise pending for 48 h, alert level),
//! self-exclusion, whether the terms must be accepted again, and statistics (openings, paid purchases, total spent,
//! photos, shards, completed collections, best rarity and openings per relative rarity level). The weekly limit goes
//! down at once and up only after 48 h, capped at 500 €. Self-exclusion (7, 30, 90 or 180 days) blocks purchases and
//! crafts, can be extended but not shortened, and is confirmed by email. The opening history is paginated and
//! searchable. Username and password can be changed (the password change signs out every device). The data export
//! holds only the member's own data, and never an unrevealed server seed.
//!
//! ## What is tested
//! `profile::{get_profile, set_weekly_limit, search_history, get_history, change_username, change_password,
//! self_exclude, waive_withdrawal, accept_current_terms}` and `export::export_user_data`.
//!
//! ## How
//! Port of `profile.test.ts` and of `describe("exportUserData")` of `account-deletion.test.ts`, plus every branch.
//! Purchases and crafts go through the real economy (`economy::Economy`) on the demo collection.

mod common;

use std::sync::Arc;

use common::{code, setup};
use economy::purchases::CreatePurchase;
use economy::Economy;
use identity::profile::{
    accept_current_terms, change_password, change_username, export_user_data, get_history, get_profile, search_history, self_exclude, set_weekly_limit,
    waive_withdrawal, HistoryQuery, MAX_WEEKLY_LIMIT_CENTS,
};
use platform::ErrorCode;

struct P {
    ctx: common::Ctx,
    eco: Arc<Economy>,
    user: String,
    slug: String,
}

/// The `beforeEach` of profile.test.ts: the demo collection and a member (age verified, waiver given, 50 € limit).
async fn profile_setup() -> P {
    let ctx = setup().await;
    let demo = test_support::create_demo_series(ctx.pool(), "", None).await;
    let user = test_support::create_user(
        ctx.pool(),
        test_support::NewUser { email: "p@test.local", username: "p", age_verified: true, withdrawal_waived: true, weekly_spend_limit_cents: Some(5000), ..Default::default() },
    )
    .await;
    let eco = Arc::new(Economy::new(ctx.p.clone()));
    eco.set_client_seed(&user, "profile-seed").await.unwrap();
    P { ctx, eco, user, slug: demo.case_slug }
}

impl P {
    async fn open(&self, quantity: i32) -> platform::Result<()> {
        let key = format!("k-{}", platform::db::new_id());
        let p = self.eco.create_purchase(CreatePurchase { user_id: &self.user, case_slug: &self.slug, quantity, idempotency_key: &key, provider: "mock" }).await?;
        self.eco.confirm_payment(&p.id, &format!("ref_{}", p.id)).await?;
        Ok(())
    }
}

/// Self-exclusion blocks purchases and crafts, can be extended but not shortened, and ends on its date.
#[tokio::test]
async fn self_exclusion_blocks_purchases_and_crafts_and_can_be_extended_but_not_shortened() {
    let t = profile_setup().await;
    let r = self_exclude(&t.ctx.p, &t.user, 30).await.unwrap();
    assert!(r.self_excluded_until > t.ctx.p.now() + chrono::Duration::days(29));
    assert!(get_profile(&t.ctx.p, &t.user).await.unwrap().self_excluded_until.is_some());
    assert_eq!(code(t.open(1).await), ErrorCode::SELF_EXCLUDED);
    assert_eq!(code(t.eco.craft_case(&t.user, &t.slug, "craft-key-1234").await), ErrorCode::SELF_EXCLUDED);
    let shorter = self_exclude(&t.ctx.p, &t.user, 7).await.unwrap_err();
    assert_eq!((shorter.code(), shorter.message()), (Some(ErrorCode::INVALID_INPUT), "You are already excluded for longer. An exclusion cannot be shortened.".to_string()));
    let odd = self_exclude(&t.ctx.p, &t.user, 12).await.unwrap_err();
    assert_eq!(odd.message(), "Choose one of the proposed durations.");
    self_exclude(&t.ctx.p, &t.user, 90).await.unwrap();
    t.ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() - interval '1 second' WHERE "id" = '{}'"#, t.user)).await;
    assert_eq!(get_profile(&t.ctx.p, &t.user).await.unwrap().self_excluded_until, None);
    t.open(1).await.unwrap();
}

/// Excluding also cancels a pending limit raise and emails a confirmation (a failing email doesn't undo it).
#[tokio::test]
async fn self_exclusion_cancels_a_pending_raise_and_is_confirmed_by_email() {
    let t = profile_setup().await;
    set_weekly_limit(&t.ctx.p, &t.user, Some(6000)).await.unwrap();
    self_exclude(&t.ctx.p, &t.user, 7).await.unwrap();
    assert_eq!(get_profile(&t.ctx.p, &t.user).await.unwrap().pending_limit, None);
    assert_eq!(t.ctx.sent_to("p@test.local").last().unwrap().subject, "Your self-exclusion is active");
}

/// No purchase until the withdrawal waiver is given.
#[tokio::test]
async fn refuses_a_purchase_until_the_withdrawal_waiver_is_given() {
    let t = profile_setup().await;
    t.ctx.exec(&format!(r#"UPDATE "User" SET "withdrawalWaivedAt" = NULL WHERE "id" = '{}'"#, t.user)).await;
    assert_eq!(code(t.open(1).await), ErrorCode::WITHDRAWAL_WAIVER_REQUIRED);
    waive_withdrawal(&t.ctx.p, &t.user).await.unwrap();
    assert!(get_profile(&t.ctx.p, &t.user).await.unwrap().withdrawal_waived);
    t.open(1).await.unwrap();
}

/// The terms are asked again until the current version is accepted.
#[tokio::test]
async fn asks_for_the_terms_again_until_the_current_version_is_accepted() {
    let t = profile_setup().await;
    assert!(get_profile(&t.ctx.p, &t.user).await.unwrap().terms_outdated);
    accept_current_terms(&t.ctx.p, &t.user).await.unwrap();
    assert!(!get_profile(&t.ctx.p, &t.user).await.unwrap().terms_outdated);
}

/// Statistics and history after a ×10 opening: 10 openings, 1 paid purchase of 26.90 €, 10 across the levels; a craft
/// is an opening, not a purchase.
#[tokio::test]
async fn aggregates_statistics_and_history() {
    let t = profile_setup().await;
    t.open(10).await.unwrap();
    let p = get_profile(&t.ctx.p, &t.user).await.unwrap();
    assert_eq!((p.stats.openings, p.stats.purchases, p.stats.total_spent_cents), (10, 1, 2690));
    assert_eq!(p.stats.counts_by_level.iter().sum::<i64>(), 10);
    assert_eq!(p.stats.total_photos, 10);
    assert_eq!(p.stats.distinct_photos, t.ctx.count("InventoryItem", "").await);
    assert!(p.stats.best_rarity.is_some());
    assert_eq!(p.weekly_spent_cents, 2690);
    assert_eq!(get_history(&t.ctx.p, &t.user, None).await.unwrap().len(), 10);
    t.ctx.exec(&format!(r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") SELECT '{}', "id", 500 FROM "Series" ON CONFLICT ("userId", "seriesId") DO UPDATE SET "balance" = 500"#, t.user)).await;
    t.eco.craft_case(&t.user, &t.slug, "craft-key-1234").await.unwrap();
    let p = get_profile(&t.ctx.p, &t.user).await.unwrap();
    assert_eq!((p.stats.openings, p.stats.purchases), (11, 1));
}

/// A fresh account: no openings, no best rarity, no alert, and the profile's own fields.
#[tokio::test]
async fn a_fresh_profile_has_empty_statistics() {
    let t = profile_setup().await;
    let p = get_profile(&t.ctx.p, &t.user).await.unwrap();
    assert_eq!((p.username.as_str(), p.email.as_str(), p.role.as_str()), ("p", "p@test.local", "USER"));
    assert_eq!((p.stats.openings, p.stats.best_rarity.clone(), p.spend_alert), (0, None, None));
    assert_eq!((p.has_password, p.google_linked, p.max_weekly_limit_cents), (false, false, MAX_WEEKLY_LIMIT_CENTS));
    assert_eq!(p.weekly_spend_limit_cents, Some(5000));
}

/// The profile carries the age check at the provider: APPROVED once the age is verified, else the latest session's status
/// (null = never started), and whether an age provider is configured (`ageCheckStatus`, `ageCheckAvailable`).
#[tokio::test]
async fn the_profile_reports_the_age_check_at_the_provider() {
    let t = profile_setup().await;
    let v = serde_json::to_value(get_profile(&t.ctx.p, &t.user).await.unwrap()).unwrap();
    assert_eq!((&v["ageCheckStatus"], &v["ageCheckAvailable"]), (&serde_json::json!("APPROVED"), &serde_json::json!(false)));
    let minor = test_support::create_user(t.ctx.pool(), test_support::NewUser { email: "m@test.local", username: "m", ..Default::default() }).await;
    let v = serde_json::to_value(get_profile(&t.ctx.p, &minor).await.unwrap()).unwrap();
    assert_eq!((&v["ageCheckStatus"], &v["ageCheckAvailable"]), (&serde_json::Value::Null, &serde_json::json!(false)));

    let didit = common::setup_with(common::settings().with("AGE_VERIFICATION", "didit")).await;
    let max = test_support::create_user(didit.pool(), test_support::NewUser { email: "max@test.local", username: "max", ..Default::default() }).await;
    for (id, status, at) in [("a1", "DECLINED", "now() - interval '1 hour'"), ("a2", "PENDING", "now()")] {
        didit
            .exec(&format!(
                r#"INSERT INTO "AgeCheckSession" ("id", "userId", "provider", "externalId", "url", "status", "createdAt", "updatedAt") VALUES ('{id}', '{max}', 'didit', '{id}', 'https://age.test', '{status}', {at}, {at})"#
            ))
            .await;
    }
    let p = get_profile(&didit.p, &max).await.unwrap();
    assert_eq!(p.age_check, catalog::age_verification::AgeCheckState { age_check_status: Some("PENDING".into()), age_check_available: true });
}

/// The limit goes down at once, up only after the delay, cancels a pending raise when lowered, and is capped.
#[tokio::test]
async fn the_limit_goes_down_at_once_up_only_after_the_delay_and_stays_capped() {
    let t = profile_setup().await;
    let p = &t.ctx.p;
    set_weekly_limit(p, &t.user, Some(2000)).await.unwrap();
    assert_eq!(get_profile(p, &t.user).await.unwrap().weekly_spend_limit_cents, Some(2000));
    let raised = set_weekly_limit(p, &t.user, Some(3000)).await.unwrap();
    assert_eq!((raised.weekly_spend_limit_cents, raised.pending_limit.as_ref().map(|l| l.cents)), (2000, Some(3000)));
    let delay = raised.pending_limit.unwrap().effective_at - p.now();
    assert!(delay <= chrono::Duration::hours(48) && delay > chrono::Duration::hours(48) - chrono::Duration::seconds(5), "{delay}");
    let profile = get_profile(p, &t.user).await.unwrap();
    assert_eq!((profile.weekly_spend_limit_cents, profile.pending_limit.map(|l| l.cents)), (Some(2000), Some(3000)));
    t.ctx.exec(&format!(r#"UPDATE "User" SET "pendingLimitAt" = now() - interval '1 second' WHERE "id" = '{}'"#, t.user)).await;
    let profile = get_profile(p, &t.user).await.unwrap();
    assert_eq!((profile.weekly_spend_limit_cents, profile.pending_limit), (Some(3000), None));
    set_weekly_limit(p, &t.user, Some(3500)).await.unwrap();
    set_weekly_limit(p, &t.user, Some(100)).await.unwrap();
    assert_eq!(get_profile(p, &t.user).await.unwrap().pending_limit, None);
    set_weekly_limit(p, &t.user, Some(0)).await.unwrap();
    assert_eq!(code(t.open(1).await), ErrorCode::SPEND_LIMIT_REACHED);
    t.ctx.exec(&format!(r#"UPDATE "User" SET "weeklySpendLimitCents" = NULL WHERE "id" = '{}'"#, t.user)).await;
    let too_high = set_weekly_limit(p, &t.user, Some(MAX_WEEKLY_LIMIT_CENTS + 1)).await.unwrap_err();
    assert_eq!((too_high.code(), too_high.message()), (Some(ErrorCode::INVALID_LIMIT), "The limit must be between 0 and 500 €.".to_string()));
    assert_eq!(code(set_weekly_limit(p, &t.user, None).await), ErrorCode::INVALID_LIMIT);
    // Without a limit, setting one applies at once, whatever its value.
    assert_eq!(set_weekly_limit(p, &t.user, Some(MAX_WEEKLY_LIMIT_CENTS)).await.unwrap().pending_limit, None);
}

/// The spending alert level follows the week's spending against the limit.
#[tokio::test]
async fn the_profile_reports_the_spending_alert_level() {
    let t = profile_setup().await;
    t.ctx.exec(&format!(r#"UPDATE "User" SET "weeklySpendLimitCents" = 3000 WHERE "id" = '{}'"#, t.user)).await;
    t.open(10).await.unwrap(); // 26.90 € of 30 €
    let p = get_profile(&t.ctx.p, &t.user).await.unwrap();
    assert_eq!(p.spend_alert, economy::spend_alert::spend_alert_level(2690, Some(3000)));
    assert!(p.spend_alert.is_some());
}

/// The export holds only the member's data.
#[tokio::test]
async fn exports_the_users_data_only() {
    let t = profile_setup().await;
    let other = test_support::create_user(t.ctx.pool(), test_support::NewUser { email: "o@test.local", username: "o", age_verified: true, withdrawal_waived: true, ..Default::default() }).await;
    t.open(1).await.unwrap();
    let data = export_user_data(&t.ctx.p, &t.user).await.unwrap();
    assert_eq!(data.user.email, "p@test.local");
    assert_eq!((data.openings.len(), data.purchases.len()), (1, 1));
    assert_eq!(export_user_data(&t.ctx.p, &other).await.unwrap().openings.len(), 0);
}

/// Messages are exported as "me"/"them", and an unrevealed server seed is never in the export; a revealed one is.
#[tokio::test]
async fn includes_messages_and_never_leaks_an_unrevealed_server_seed() {
    let t = profile_setup().await;
    let owner = t.ctx.member("gus", None).await;
    t.ctx.exec(&format!(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName") VALUES ('cr-gus', '{}', 'gus', 'Gus')"#, owner.id)).await;
    t.ctx.exec(&format!(r#"INSERT INTO "Conversation" ("id", "userId", "creatorId") VALUES ('c1', '{}', 'cr-gus')"#, t.user)).await;
    t.ctx.exec(&format!(r#"INSERT INTO "Message" ("id", "conversationId", "senderId", "body") VALUES ('m1', 'c1', '{}', 'hi gus'), ('m2', 'c1', '{}', 'hello')"#, t.user, owner.id)).await;
    let data = export_user_data(&t.ctx.p, &t.user).await.unwrap();
    assert_eq!(data.conversations[0].with, "gus");
    assert_eq!(data.conversations[0].messages.iter().map(|m| (m.from, m.body.as_str())).collect::<Vec<_>>(), vec![("me", "hi gus"), ("them", "hello")]);
    assert!(!data.fairness_seeds.is_empty());
    assert!(data.fairness_seeds.iter().all(|s| s.server_seed.is_none()));
    t.eco.rotate_seed(&t.user).await.unwrap();
    let data = export_user_data(&t.ctx.p, &t.user).await.unwrap();
    assert_eq!(data.fairness_seeds.iter().filter(|s| s.server_seed.is_some()).count(), 1);
    // The creator sees the member's username as the other side.
    assert_eq!(export_user_data(&t.ctx.p, &owner.id).await.unwrap().conversations[0].with, "p");
}

/// The feature board: the member's comments (removed ones left out) and votes, with the request's title, oldest first.
#[tokio::test]
async fn exports_feature_comments_and_votes() {
    let t = profile_setup().await;
    let owner = t.ctx.member("gus", None).await;
    let (me, o) = (&t.user, &owner.id);
    for sql in [
        format!(r#"INSERT INTO "FeatureRequest" ("id", "userId", "title", "description") VALUES ('fr', '{o}', 'Dark mode', 'D')"#),
        format!(r#"INSERT INTO "FeatureComment" ("id", "requestId", "userId", "body", "createdAt") VALUES ('c1', 'fr', '{me}', 'Yes please', '2026-11-01T10:00:00')"#),
        format!(r#"INSERT INTO "FeatureComment" ("id", "requestId", "userId", "body", "createdAt", "deletedAt") VALUES ('c2', 'fr', '{me}', '', '2026-11-02T10:00:00', now())"#),
        format!(r#"INSERT INTO "FeatureComment" ("id", "requestId", "userId", "body") VALUES ('c3', 'fr', '{o}', 'Thanks')"#),
        format!(r#"INSERT INTO "FeatureVote" ("requestId", "userId", "value", "createdAt") VALUES ('fr', '{me}', -1, '2026-11-03T10:00:00')"#),
    ] {
        t.ctx.exec(&sql).await;
    }
    let v = serde_json::to_value(export_user_data(&t.ctx.p, me).await.unwrap()).unwrap();
    assert_eq!(v["featureComments"], serde_json::json!([{ "request": "Dark mode", "body": "Yes please", "createdAt": "2026-11-01T10:00:00.000Z" }]));
    assert_eq!(v["featureVotes"], serde_json::json!([{ "request": "Dark mode", "value": -1, "createdAt": "2026-11-03T10:00:00.000Z" }]));
}

/// Favourite cases: slug and name, oldest first; another member's are not in the export.
#[tokio::test]
async fn exports_favourite_cases() {
    let t = profile_setup().await;
    let other = t.ctx.member("gus", None).await;
    let case_id: String = sqlx::query_scalar(r#"SELECT "id" FROM "Case" LIMIT 1"#).fetch_one(t.ctx.pool()).await.unwrap();
    let (me, o) = (&t.user, &other.id);
    t.ctx.exec(&format!(r#"INSERT INTO "Favourite" ("userId", "caseId", "createdAt") VALUES ('{me}', '{case_id}', '2026-11-04T10:00:00'), ('{o}', '{case_id}', '2026-11-05T10:00:00')"#)).await;
    let v = serde_json::to_value(export_user_data(&t.ctx.p, me).await.unwrap()).unwrap();
    assert_eq!(v["favourites"], serde_json::json!([{ "case": "golden-hour", "name": "Case Golden Hour", "createdAt": "2026-11-04T10:00:00.000Z" }]));
}

/// The export's JSON has the keys of the Node export, in its order.
#[tokio::test]
async fn the_export_has_the_shape_of_the_node_export() {
    let t = profile_setup().await;
    t.open(1).await.unwrap();
    let v = serde_json::to_value(export_user_data(&t.ctx.p, &t.user).await.unwrap()).unwrap();
    let text = serde_json::to_string(&export_user_data(&t.ctx.p, &t.user).await.unwrap()).unwrap();
    let order = ["exportedAt", "user", "purchases", "openings", "inventory", "shardBalances", "shardTransactions", "fairnessSeeds", "conversations", "blockedUsers", "reportsFiled", "invoices", "creator", "betaAccessRequest", "feedback", "featureRequests", "featureComments", "featureVotes", "favourites", "trades"];
    let positions: Vec<usize> = order.iter().map(|k| text.find(&format!("\"{k}\":")).unwrap()).collect();
    assert!(positions.windows(2).all(|w| w[0] < w[1]), "keys out of order");
    assert_eq!(v["user"]["referredBy"], serde_json::Value::Null);
    assert!(v["openings"][0]["photo"]["number"].as_i64().is_some());
    assert!(v["exportedAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(v["creator"], serde_json::Value::Null);
    assert!(text.contains(r#""reportsFiled":{"photos":[],"collections":[],"messages":[]}"#), "{text}");
    // Flag dsa off and nothing to export: no DSA section, as before the DSA tools.
    assert!(!text.contains(r#""dsa":"#), "{text}");
}

/// The history paginates (5 per page minimum), filters bundles, searches by photo number and title, and by date.
#[tokio::test]
async fn paginates_and_filters_the_history() {
    let t = profile_setup().await;
    t.open(10).await.unwrap();
    t.open(1).await.unwrap();
    let p = &t.ctx.p;
    let all = search_history(p, &t.user, &HistoryQuery { page_size: Some(5), ..Default::default() }).await.unwrap();
    assert_eq!((all.total, all.openings.len(), all.page, all.page_size), (11, 5, 1, 5));
    assert_eq!(search_history(p, &t.user, &HistoryQuery { page_size: Some(5), page: Some(3), ..Default::default() }).await.unwrap().openings.len(), 1);
    assert_eq!(search_history(p, &t.user, &HistoryQuery { bundle: true, ..Default::default() }).await.unwrap().total, 10);
    assert_eq!(search_history(p, &t.user, &HistoryQuery { q: Some("zzz-no-match".into()), ..Default::default() }).await.unwrap().total, 0);
    let first = &all.openings[0];
    assert!(search_history(p, &t.user, &HistoryQuery { q: Some(format!("#{}", first.photo.number)), ..Default::default() }).await.unwrap().total > 0);
    assert!(search_history(p, &t.user, &HistoryQuery { q: Some(first.photo.title.to_uppercase()), ..Default::default() }).await.unwrap().total > 0);
    assert_eq!(search_history(p, &t.user, &HistoryQuery { from: Some(p.now() + chrono::Duration::days(1)), ..Default::default() }).await.unwrap().total, 0);
    assert_eq!(search_history(p, &t.user, &HistoryQuery { to: Some(p.now() - chrono::Duration::days(1)), ..Default::default() }).await.unwrap().total, 0);
    // Page size is clamped to 5..100, the page to >= 1; newest first unless asked otherwise.
    let clamped = search_history(p, &t.user, &HistoryQuery { page_size: Some(1), page: Some(0), ..Default::default() }).await.unwrap();
    assert_eq!((clamped.page, clamped.page_size), (1, 5));
    let asc = search_history(p, &t.user, &HistoryQuery { order: Some("asc".into()), page_size: Some(100), ..Default::default() }).await.unwrap();
    assert!(asc.openings.windows(2).all(|w| w[0].at <= w[1].at));
    assert_eq!(asc.openings[0].bundle, 10);
    assert_eq!(search_history(p, &t.user, &HistoryQuery { only_new: true, ..Default::default() }).await.unwrap().total, t.ctx.count("Opening", r#""isNew" = true"#).await);
    // Searching the case or the collection title finds them too.
    assert_eq!(search_history(p, &t.user, &HistoryQuery { q: Some("golden hour".into()), ..Default::default() }).await.unwrap().total, 11);
}

/// The username format and uniqueness are checked.
#[tokio::test]
async fn changes_the_username_with_format_and_uniqueness_checked() {
    let t = profile_setup().await;
    test_support::create_user(t.ctx.pool(), test_support::NewUser { email: "o@test.local", username: "taken", ..Default::default() }).await;
    let taken = change_username(&t.ctx.p, &t.user, "taken").await.unwrap_err();
    assert_eq!((taken.code(), taken.message()), (Some(ErrorCode::USERNAME_TAKEN), "This username is already taken.".to_string()));
    let bad = change_username(&t.ctx.p, &t.user, "no spaces").await.unwrap_err();
    assert_eq!((bad.code(), bad.message()), (Some(ErrorCode::INVALID_INPUT), "3 to 20 characters: letters, digits or _".to_string()));
    assert_eq!(change_username(&t.ctx.p, &t.user, "fresh_name").await.unwrap().username, "fresh_name");
    assert_eq!(get_profile(&t.ctx.p, &t.user).await.unwrap().username, "fresh_name");
}

/// The current password is required, the new one must be strong, every session is revoked.
#[tokio::test]
async fn changes_the_password_only_with_the_current_one_and_revokes_sessions() {
    let t = profile_setup().await;
    let hash = platform::password::hash_password("old-password-123").await;
    sqlx::query(r#"UPDATE "User" SET "passwordHash" = $2 WHERE "id" = $1"#).bind(&t.user).bind(hash).execute(t.ctx.pool()).await.unwrap();
    let wrong = change_password(&t.ctx.p, &t.user, Some("wrong"), "new-password-456").await.unwrap_err();
    assert_eq!((wrong.code(), wrong.message()), (Some(ErrorCode::INVALID_CREDENTIALS), "Incorrect current password.".to_string()));
    assert_eq!(code(change_password(&t.ctx.p, &t.user, Some("old-password-123"), "short").await), ErrorCode::WEAK_PASSWORD);
    t.ctx.session_for(&t.user).await;
    change_password(&t.ctx.p, &t.user, Some("old-password-123"), "new-password-456").await.unwrap();
    assert_eq!(t.ctx.count("Session", &format!(r#""userId" = '{}'"#, t.user)).await, 0);
    assert!(platform::password::verify_password("new-password-456", t.ctx.user_by_id(&t.user).await.password_hash.as_deref()).await);
}

/// An account without a password (Google only) adds one without giving a current one.
#[tokio::test]
async fn a_password_less_account_adds_a_password_without_a_current_one() {
    let t = profile_setup().await;
    change_password(&t.ctx.p, &t.user, None, "a-brand-new-password").await.unwrap();
    assert!(get_profile(&t.ctx.p, &t.user).await.unwrap().has_password);
}
