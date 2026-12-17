//! # Feature: the OnlyCase game on Discord (rust/crates/discord/src/game.rs)
//!
//! Who may play (a linked account that holds the Member role), and the site's own game as the bot shows it: quests
//! claimed from Discord count as beta points on the site (once), a new level is noticed, collections and the
//! leaderboard read the same data as the site.
//!
//! ## How
//! A real database per test; the bot's screens are built from the same `engagement` / `catalog` calls as `bot::game`.

use std::sync::Arc;

use discord::game;
use discord::lang::Lang;
use discord::store;
use engagement::beta_score::beta_scoreboard;
use engagement::quests::{claim_all_quests, quest_board};
use platform::{Platform, Settings};
use test_support::{create_fan, TestDb};

async fn platform() -> (TestDb, Arc<Platform>) {
    let db = TestDb::new().await;
    let p = Arc::new(Platform::for_tests(db.pool.clone(), Settings::development()));
    (db, p)
}

#[tokio::test]
async fn only_members_play() {
    let (_db, p) = platform().await;
    let rules = store::role_rules(&p).await.unwrap();
    assert_eq!(game::blocked(None, rules), Some(game::Blocked::NotLinked));

    let id = create_fan(&p.pool, "z@x.test", "zoe").await;
    store::link(&p, &id, "555", "zoe#1").await.unwrap();
    // The fan never ticked the 18+ box: linked, but not a member.
    let l = store::linked_by_discord(&p, "555").await.unwrap().unwrap();
    assert_eq!(game::blocked(Some(&l.state), rules), Some(game::Blocked::NotMember));

    sqlx::query(r#"UPDATE "User" SET "adultDeclaredAt" = now() WHERE "id" = $1"#).bind(&id).execute(&p.pool).await.unwrap();
    let l = store::linked_by_discord(&p, "555").await.unwrap().unwrap();
    assert_eq!(game::blocked(Some(&l.state), rules), None);
}

#[tokio::test]
async fn quests_claimed_from_discord_count_on_the_site_once() {
    let (_db, p) = platform().await;
    let id = create_fan(&p.pool, "q@x.test", "quentin").await;
    store::link(&p, &id, "777", "q#1").await.unwrap();

    // « Come by today » is done as soon as one comes by: there is something to claim.
    let b = quest_board(&p, &id).await.unwrap();
    assert!(b.claimable >= 1);
    let waiting = game::claimable_points(&b);
    assert!(waiting >= 1);
    let screen: Vec<String> = b.daily.quests.iter().map(|q| game::quest_line(q, Lang::Fr)).collect();
    assert!(screen.iter().any(|l| l.contains("Passer aujourd'hui") && l.contains("à réclamer")), "{screen:?}");

    let before = store::linked_by_discord(&p, "777").await.unwrap().unwrap().state.beta_points;
    let got = claim_all_quests(&p, &id).await.unwrap().points;
    assert!(i64::from(got) >= waiting);
    // The points are the site's: the linked account (and so the Discord role) sees them.
    let after = store::linked_by_discord(&p, "777").await.unwrap().unwrap().state.beta_points;
    assert_eq!(after, before + i64::from(got));
    // A second click pays nothing.
    assert_eq!(claim_all_quests(&p, &id).await.unwrap().points, 0);
    let b = quest_board(&p, &id).await.unwrap();
    assert_eq!(game::claimable_points(&b), 0);
    assert!(b.daily.quests.iter().any(|q| q.claimed && game::quest_line(q, Lang::En).starts_with('✅')));

    // The member is on the board now, under their site username.
    let s = beta_scoreboard(&p, &id).await.unwrap();
    let lines = game::leaderboard_lines(&s, Lang::En);
    assert!(lines.iter().any(|l| l.contains("quentin") && l.contains("← you")), "{lines:?}");
}

#[tokio::test]
async fn an_empty_collection_and_a_fresh_board() {
    let (_db, p) = platform().await;
    let id = create_fan(&p.pool, "c@x.test", "camille").await;
    let cs = catalog::creator::list_my_collections(&p, &id).await.unwrap();
    assert!(cs.is_empty());
    assert_eq!(game::completed(&cs), (0, 0));
    let s = beta_scoreboard(&p, &id).await.unwrap();
    let lines = game::leaderboard_lines(&s, Lang::Fr);
    assert!(lines.last().unwrap().contains("réclame une quête"), "{lines:?}");
    let streaks = engagement::streaks::list_my_streaks(&p, &id).await.unwrap();
    assert!(game::streak_lines(&streaks, Lang::En).is_empty());
}
