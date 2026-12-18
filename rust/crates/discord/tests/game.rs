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
    let cs = game::my_collections(&p, &id).await.unwrap();
    assert!(cs.is_empty());
    assert_eq!(game::completed(&cs), (0, 0));
    let s = beta_scoreboard(&p, &id).await.unwrap();
    let lines = game::leaderboard_lines(&s, Lang::Fr);
    assert!(lines.last().unwrap().contains("réclame une quête"), "{lines:?}");
    let streaks = engagement::streaks::list_my_streaks(&p, &id).await.unwrap();
    assert!(game::streak_lines(&streaks, Lang::En).is_empty());
}

/// The bot runs without the site's keys (systemd hides them, docs/DISCORD.md): in production settings with no
/// SEED_MASTER_KEY and private media on, every screen of /play still reads (18/12: the collections signed thumbnail addresses and /play
/// failed with « SEED_MASTER_KEY is missing »).
#[tokio::test]
async fn play_needs_none_of_the_sites_keys() {
    let db = TestDb::new().await;
    let settings = Settings::development().with("NODE_ENV", "production").without("SEED_MASTER_KEY");
    let p = Arc::new(Platform::for_tests(db.pool.clone(), settings));
    let demo = test_support::create_demo_series(&p.pool, "", None).await;
    let id = create_fan(&p.pool, "k@x.test", "kim").await;
    // One photo of the demo collection, twice.
    sqlx::query(r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source") SELECT $1, "id", 2, 'DRAW' FROM "Photo" WHERE "seriesId" = $2 AND "number" = 1"#)
        .bind(&id)
        .bind(&demo.series_id)
        .execute(&p.pool)
        .await
        .unwrap();

    // As in production: private media on, so the site signs its media addresses.
    p.flags.set(&id, platform::Flag::PrivateMedia, true, test_support::now()).await.unwrap();
    // The site's listing needs the key; the bot's doesn't.
    assert!(catalog::creator::list_my_collections(&p, &id).await.is_err());
    let cs = game::my_collections(&p, &id).await.unwrap();
    assert_eq!(cs.len(), 1);
    quest_board(&p, &id).await.unwrap();
    engagement::streaks::list_my_streaks(&p, &id).await.unwrap();
    beta_scoreboard(&p, &id).await.unwrap();
    engagement::referrals::get_my_referrals(&p, &id).await.unwrap();
    discord::cases::openable(&p, &id).await.unwrap();
    discord::cases::referral_credits(&p, &id).await.unwrap();
    discord::cases::on_sale(&p, &id).await.unwrap();
}

/// The bot's collections give the site's numbers.
#[tokio::test]
async fn collections_match_the_site() {
    let (_db, p) = platform().await;
    let demo = test_support::create_demo_series(&p.pool, "", None).await;
    let id = create_fan(&p.pool, "m@x.test", "mia").await;
    sqlx::query(
        r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "source")
           SELECT $1, "id", CASE WHEN "number" = 2 THEN 3 ELSE 1 END, 'DRAW' FROM "Photo" WHERE "seriesId" = $2 AND "number" IN (1, 2, 99)"#,
    )
    .bind(&id)
    .bind(&demo.series_id)
    .execute(&p.pool)
    .await
    .unwrap();
    sqlx::query(r#"INSERT INTO "ShardBalance" ("userId", "seriesId", "balance") VALUES ($1, $2, 7)"#).bind(&id).bind(&demo.series_id).execute(&p.pool).await.unwrap();

    let site = catalog::creator::list_my_collections(&p, &id).await.unwrap();
    let bot = game::my_collections(&p, &id).await.unwrap();
    assert_eq!(bot.len(), site.len());
    let (s, b) = (&site[0], &bot[0]);
    assert_eq!((b.title.as_str(), b.creator_name.as_str()), (s.title.as_str(), s.creator.display_name.as_str()));
    assert_eq!((b.owned, b.total, b.duplicates, b.shard_balance, b.completed), (s.owned, s.total, s.duplicates, s.shard_balance, s.completed_at.is_some()));
    assert_eq!((b.owned, b.total, b.duplicates, b.shard_balance), (2, 18, 2, 7), "the bonus photo is left out");
    let lines = game::collection_lines(&bot, Lang::En);
    assert!(lines[0].contains("`2/18`") && lines[0].contains("✦ 7") && lines[0].contains("2 spare"), "{lines:?}");
}
