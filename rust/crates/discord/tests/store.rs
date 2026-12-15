//! # Feature: the Discord bot's data (rust/crates/discord/src/store.rs)
//!
//! Links between OnlyCase and Discord accounts (one each way), what the bot reads of a linked account (and the roles it
//! gives), drafts decided once, sanctions and the ban mirror, tickets, the persistent state, the flags it watches.
//!
//! ## How
//! A real database per test (`test_support::TestDb`), accounts made with the shared fixtures, then plain SQL to set
//! the account details the roles depend on.

use std::collections::BTreeSet;
use std::sync::Arc;

use discord::flags_watch;
use discord::roles::{self, ManagedRole};
use discord::store::{self, DraftKind, LinkOutcome, SanctionKind};
use platform::{Platform, Settings};
use test_support::{create_fan, create_user, now, NewUser, TestDb};

async fn platform() -> (TestDb, Arc<Platform>) {
    let db = TestDb::new().await;
    let p = Arc::new(Platform::for_tests(db.pool.clone(), Settings::development()));
    (db, p)
}

async fn sql(p: &Platform, q: &str, id: &str) {
    sqlx::query(q).bind(id).execute(&p.pool).await.unwrap();
}

#[tokio::test]
async fn one_discord_account_per_onlycase_account_and_back() {
    let (_db, p) = platform().await;
    let a = create_fan(&p.pool, "a@x.test", "alice").await;
    let b = create_fan(&p.pool, "b@x.test", "bob").await;

    assert_eq!(store::link(&p, &a, "111", "alice#1").await.unwrap(), LinkOutcome::Linked { replaced: None });
    // Same link again: fine, nothing replaced.
    assert_eq!(store::link(&p, &a, "111", "alice#1").await.unwrap(), LinkOutcome::Linked { replaced: None });
    // Bob can't take Alice's Discord account.
    assert_eq!(store::link(&p, &b, "111", "bob").await.unwrap(), LinkOutcome::DiscordTaken);
    // Alice moves to another Discord account: the old one is reported (its roles must go).
    assert_eq!(store::link(&p, &a, "222", "alice#2").await.unwrap(), LinkOutcome::Linked { replaced: Some("111".into()) });
    assert!(store::linked_by_discord(&p, "111").await.unwrap().is_none());
    assert_eq!(store::linked_by_discord(&p, "222").await.unwrap().unwrap().username, "alice");
    // Now 111 is free for Bob.
    assert_eq!(store::link(&p, &b, "111", "bob").await.unwrap(), LinkOutcome::Linked { replaced: None });
    assert_eq!(store::count_links(&p).await.unwrap(), 2);

    assert!(store::unlink(&p, "222").await.unwrap());
    assert!(!store::unlink(&p, "222").await.unwrap());
    assert_eq!(store::count_links(&p).await.unwrap(), 1);
}

#[tokio::test]
async fn what_the_bot_reads_of_an_account_and_the_roles_it_gives() {
    let (_db, p) = platform().await;
    let a = create_fan(&p.pool, "a@x.test", "alice").await;
    store::link(&p, &a, "111", "alice").await.unwrap();
    let rules = store::role_rules(&p).await.unwrap();
    assert!(rules.age_verification && rules.beta_levels, "both flags are on by default");

    // create_fan never ticked the adult box: no role at all.
    let l = store::linked_by_discord(&p, "111").await.unwrap().unwrap();
    assert!(l.state.email_verified && l.state.age_verified && !l.state.adult_declared);
    assert!(roles::desired(&l.state, rules).is_empty());

    sql(&p, r#"UPDATE "User" SET "adultDeclaredAt" = now(), "role" = 'ADMIN' WHERE "id" = $1"#, &a).await;
    sqlx::query(r#"INSERT INTO "Creator" ("id", "userId", "handle", "displayName", "kycVerifiedAt") VALUES ('c1', $1, 'alice', 'Alice', now())"#).bind(&a).execute(&p.pool).await.unwrap();
    for (i, pts) in [30, 25].iter().enumerate() {
        sqlx::query(r#"INSERT INTO "BetaPoint" ("id", "userId", "reason", "sourceId", "points") VALUES ($1, $2, 'QUEST', $3, $4)"#)
            .bind(format!("bp{i}"))
            .bind(&a)
            .bind(format!("src{i}"))
            .bind(pts)
            .execute(&p.pool)
            .await
            .unwrap();
    }
    let l = store::linked_by_discord(&p, "111").await.unwrap().unwrap();
    assert_eq!(l.state.beta_points, 55);
    assert_eq!(
        roles::desired(&l.state, rules),
        BTreeSet::from([ManagedRole::Member, ManagedRole::Creator, ManagedRole::Staff, ManagedRole::Level(3)])
    );

    // A creator mode switched off is no creator role.
    sql(&p, r#"UPDATE "Creator" SET "active" = false WHERE "userId" = $1"#, &a).await;
    assert!(!store::linked_by_discord(&p, "111").await.unwrap().unwrap().state.verified_creator);

    // Banned, or taken down: nothing.
    sql(&p, r#"UPDATE "User" SET "takenDownAt" = now() WHERE "id" = $1"#, &a).await;
    let l = store::linked_by_discord(&p, "111").await.unwrap().unwrap();
    assert!(l.state.deleted && roles::desired(&l.state, rules).is_empty());
    sql(&p, r#"UPDATE "User" SET "takenDownAt" = NULL, "bannedAt" = now() WHERE "id" = $1"#, &a).await;
    let l = store::linked_by_discord(&p, "111").await.unwrap().unwrap();
    assert!(l.banned_at.is_some() && roles::desired(&l.state, rules).is_empty());

    assert_eq!(store::all_linked(&p).await.unwrap().len(), 1);
}

#[tokio::test]
async fn the_flags_change_the_rules() {
    let (_db, p) = platform().await;
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('ageVerification', false, now()), ('betaScore', false, now())"#).execute(&p.pool).await.unwrap();
    p.flags.reset();
    let rules = store::role_rules(&p).await.unwrap();
    assert!(!rules.age_verification && !rules.beta_levels);
}

#[tokio::test]
async fn a_draft_per_source_decided_once() {
    let (_db, p) = platform().await;
    let d = store::create_draft(&p, DraftKind::Devlog, "pr:105", "✨ Titre", "Texte").await.unwrap().unwrap();
    assert_eq!((d.kind.as_str(), d.status.as_str()), ("devlog", "PENDING"));
    // A webhook delivered twice makes no second draft.
    assert!(store::create_draft(&p, DraftKind::Devlog, "pr:105", "autre", "").await.unwrap().is_none());
    assert_eq!(store::unposted_drafts(&p).await.unwrap().len(), 1);
    store::set_staff_message(&p, &d.id, "999").await.unwrap();
    assert!(store::unposted_drafts(&p).await.unwrap().is_empty());

    assert!(store::edit_draft(&p, &d.id, "Nouveau titre", "Nouveau texte").await.unwrap());
    // Two moderators click « Publier » at the same time: only one wins.
    let (x, y) = tokio::join!(store::decide_draft(&p, &d.id, "PUBLISHED", "1"), store::decide_draft(&p, &d.id, "PUBLISHED", "2"));
    let winners = [x.unwrap(), y.unwrap()].into_iter().flatten().collect::<Vec<_>>();
    assert_eq!(winners.len(), 1);
    assert_eq!(winners[0].title, "Nouveau titre");
    assert!(!store::edit_draft(&p, &d.id, "trop tard", "").await.unwrap());
    assert!(store::decide_draft(&p, &d.id, "IGNORED", "3").await.unwrap().is_none());
    assert_eq!(store::count_pending_drafts(&p).await.unwrap(), 0);

    // A failed publication puts it back.
    store::reopen_draft(&p, &d.id).await.unwrap();
    assert_eq!(store::count_pending_drafts(&p).await.unwrap(), 1);
}

#[tokio::test]
async fn sanctions_and_the_ban_mirror() {
    let (_db, p) = platform().await;
    let banned_at = now();
    assert!(!store::ban_mirrored(&p, "111", banned_at).await.unwrap());
    // A moderator's own ban is not the mirror of the site's ban.
    store::add_sanction(&p, "111", Some("42"), SanctionKind::Ban, "spam", None).await.unwrap();
    assert!(!store::ban_mirrored(&p, "111", banned_at).await.unwrap());
    store::add_sanction(&p, "111", None, SanctionKind::Ban, "Compte banni sur OnlyCase", None).await.unwrap();
    assert!(store::ban_mirrored(&p, "111", banned_at).await.unwrap());
    // Banned again later on the site: mirrored again.
    assert!(!store::ban_mirrored(&p, "111", banned_at + chrono::Duration::days(1)).await.unwrap());

    store::add_sanction(&p, "111", Some("42"), SanctionKind::Timeout, "flood", Some(60)).await.unwrap();
    let list = store::sanctions(&p, "111", 10).await.unwrap();
    assert_eq!(list.len(), 3);
    assert_eq!(list.iter().find(|s| s.kind == "TIMEOUT").unwrap().duration_minutes, Some(60));
    assert!(store::sanctions(&p, "222", 10).await.unwrap().is_empty());
}

#[tokio::test]
async fn tickets_close_once() {
    let (_db, p) = platform().await;
    store::open_ticket(&p, "t1", "111", "bug", "Le craft plante").await.unwrap();
    store::open_ticket(&p, "t2", "111", "other", "Question").await.unwrap();
    assert_eq!(store::open_tickets_of(&p, "111").await.unwrap(), 2);
    let t = store::ticket_by_thread(&p, "t1").await.unwrap().unwrap();
    assert_eq!((t.category.as_str(), t.subject.as_str(), t.closed_at), ("bug", "Le craft plante", None));
    assert!(store::close_ticket(&p, "t1", "42").await.unwrap());
    assert!(!store::close_ticket(&p, "t1", "42").await.unwrap());
    assert_eq!(store::open_tickets_of(&p, "111").await.unwrap(), 1);
    assert!(store::ticket_by_thread(&p, "nope").await.unwrap().is_none());
}

#[tokio::test]
async fn state_and_flags() {
    let (_db, p) = platform().await;
    assert_eq!(store::get_state::<Vec<u32>>(&p, "k").await.unwrap(), None);
    store::put_state(&p, "k", &vec![1, 2]).await.unwrap();
    store::put_state(&p, "k", &vec![3]).await.unwrap();
    assert_eq!(store::get_state::<Vec<u32>>(&p, "k").await.unwrap(), Some(vec![3]));

    let before = flags_watch::snapshot(&store::flag_rows(&p).await.unwrap());
    sqlx::query(r#"INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ('twoFactor', true, now()), ('newsletter', true, now())"#).execute(&p.pool).await.unwrap();
    let rows = store::flag_rows(&p).await.unwrap();
    let on: Vec<String> = flags_watch::switched_on(Some(&before), &rows).into_iter().map(|r| r.key).collect();
    assert_eq!(on, vec!["twoFactor"]);
}

#[tokio::test]
async fn a_user_without_verified_email_reads_as_such() {
    let (_db, p) = platform().await;
    let u = create_user(&p.pool, NewUser { email: "u@x.test", username: "u", ..Default::default() }).await;
    store::link(&p, &u, "333", "u").await.unwrap();
    let l = store::linked_by_discord(&p, "333").await.unwrap().unwrap();
    assert!(!l.state.email_verified && !l.state.age_verified && !l.state.admin && l.state.beta_points == 0);
}
