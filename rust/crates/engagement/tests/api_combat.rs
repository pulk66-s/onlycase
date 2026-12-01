//! # Feature: card combat against trainers (flag `combat`, off by default)
//!
//! `GET /api/combat` (the screen), `POST /api/combat/games` (start, `{ trainer, deck }`) and `POST /api/combat/games/{id}`
//! (`{ ply, attacker, target }` or `{ forfeit: true }`): flag first, then the session, then the body. Only owned photos of
//! collections whose creator allowed combat can be played, with the stats of the public hash whatever their rarity or a foil
//! copy; training cards complete any deck. The server replays every game. Wins only earn badges and trainer levels:
//! no purchase, opening, éclat, subscription, invoice, draw seed or copy ever changes. Unavailable during a self-exclusion.
//!
//! ## What is tested
//! `engagement::combat::{get_combat, start_game, play_move}` and the three routes of src/http.rs — the tests of
//! `src/server/combat.test.ts`.
//!
//! ## How
//! The demo collection, its creator and a fan with verified age; copies written in SQL; requests through the router.

mod common;

use axum::http::StatusCode;
use common::{code, err_code, setup, Ctx};
use engagement::combat::engine::{card_stats, combat_seed, hash_combat_seed, new_game, play_turn, replay, trainer_of, Move, Stats};
use engagement::combat::{get_combat, play_move, start_game, PlayInput};
use platform::ErrorCode;
use serde_json::{json, Value};

const TRAINING: [&str; 5] = ["t:rempart", "t:garde", "t:equilibre", "t:elan", "t:eclair"];

fn deck(cards: &[&str]) -> Vec<String> {
    cards.iter().map(|s| s.to_string()).collect()
}

async fn photos(ctx: &Ctx) -> Vec<(String, i64)> {
    sqlx::query_as::<_, (String, i32)>(r#"SELECT "id", "number" FROM "Photo" WHERE "seriesId" = $1 AND NOT "isBonus" ORDER BY "number""#)
        .bind(&ctx.demo.series_id)
        .fetch_all(ctx.pool())
        .await
        .unwrap()
        .into_iter()
        .map(|(id, n)| (id, i64::from(n)))
        .collect()
}

async fn give(ctx: &Ctx, user: &str, photo: &str, quantity: i32, foils: i32) {
    sqlx::query(
        r#"INSERT INTO "InventoryItem" ("userId", "photoId", "quantity", "foils", "source") VALUES ($1, $2, $3, $4, 'DRAW')
           ON CONFLICT ("userId", "photoId") DO UPDATE SET "quantity" = $3, "foils" = $4"#,
    )
    .bind(user)
    .bind(photo)
    .bind(quantity)
    .bind(foils)
    .execute(ctx.pool())
    .await
    .unwrap();
}

async fn allow(ctx: &Ctx, on: bool) {
    ctx.exec(&format!(r#"UPDATE "Series" SET "combatAllowedAt" = {} WHERE "id" = '{}'"#, if on { "now()" } else { "NULL" }, ctx.demo.series_id)).await;
}

async fn combat_ctx() -> Ctx {
    let ctx = setup().await;
    ctx.set_flag("combat", true).await;
    ctx
}

/// Plays a game to its end: the member's first card in play on the trainer's first card in play.
async fn play_out(ctx: &Ctx, user: &str, game: &str) -> Value {
    for _ in 0..30 {
        let g = get_combat(&ctx.p, user).await.unwrap()["active"].clone();
        let a = g["player"].as_array().unwrap().iter().position(|f| f["hp"].as_i64().unwrap() > 0).unwrap() as i64;
        let t = g["opponent"].as_array().unwrap().iter().position(|f| f["hp"].as_i64().unwrap() > 0).unwrap() as i64;
        let r = play_move(&ctx.p, user, game, PlayInput::Move { ply: g["ply"].as_i64().unwrap(), attacker: a, target: t }).await.unwrap();
        if r["game"]["status"] != "ACTIVE" {
            return r;
        }
    }
    panic!("the game did not end");
}

/// Everything of value or money: none of it may change because of combat.
async fn value_tables(ctx: &Ctx, user: &str) -> Vec<i64> {
    let mut out = Vec::new();
    for t in [
        "Purchase", "Opening", "ShardTransaction", "ShardBalance", "Subscription", "Invoice", "BetaPoint", "StreakReward", "CreatorStreak", "SeriesCompletion",
        "PityState", "TradeOffer", "Referral",
    ] {
        out.push(ctx.count(t, "").await);
    }
    out.push(ctx.scalar(r#"SELECT COALESCE(sum("quantity" * 100 + "foils"), 0)::bigint FROM "InventoryItem""#).await);
    out.push(ctx.scalar(r#"SELECT COALESCE(sum("nextNonce"), 0)::bigint FROM "ServerSeed""#).await);
    out.push(ctx.count("ServerSeed", "").await);
    out.push(ctx.scalar::<i32>(&format!(r#"SELECT "testBudgetCents" + "referralCredits" FROM "User" WHERE "id" = '{user}'"#)).await.into());
    out
}

/// Off by default: the three routes answer 503 FEATURE_DISABLED, even without a session.
#[tokio::test]
async fn the_flag_is_off_by_default() {
    let ctx = setup().await;
    let fan = ctx.cookie(&ctx.fan).await;
    for (method, uri, body) in [("GET", "/api/combat", None), ("POST", "/api/combat/games", Some(json!({ "trainer": 1, "deck": TRAINING }))), ("POST", "/api/combat/games/x", Some(json!({ "forfeit": true })))] {
        for cookie in [None, Some(fan.as_str())] {
            let (status, b, _) = ctx.call(method, uri, cookie, body.clone(), &[]).await;
            assert_eq!((status, err_code(&b)), (StatusCode::SERVICE_UNAVAILABLE, "FEATURE_DISABLED"), "{uri}");
        }
    }
}

/// Flag on: session only (401), the screen, a game through the routes, bodies checked like zod (400 INVALID_BODY).
#[tokio::test]
async fn the_routes() {
    let ctx = combat_ctx().await;
    let (status, _, _) = ctx.call("GET", "/api/combat", None, None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, body, _) = ctx.call("GET", "/api/combat", Some(&fan), None, &[]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((body["available"].clone(), body["progress"]["level"].clone(), body["cards"].clone(), body["active"].clone()), (json!(true), json!(1), json!([]), Value::Null));
    assert_eq!(body["training"].as_array().unwrap().len(), 5);
    assert_eq!(body["trainers"][2], json!({ "level": 3, "key": "ines", "name": "Inès", "points": 55, "unlocked": false, "beaten": false }));
    for bad in [json!({ "trainer": 4, "deck": TRAINING }), json!({ "trainer": 1, "deck": &TRAINING[..4] }), json!({ "trainer": 1, "deck": ["t:", "t:garde", "t:equilibre", "t:elan", "t:eclair"] })] {
        let (status, b, _) = ctx.call("POST", "/api/combat/games", Some(&fan), Some(bad), &[]).await;
        assert_eq!((status, err_code(&b)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    }
    let (status, g, _) = ctx.call("POST", "/api/combat/games", Some(&fan), Some(json!({ "trainer": 1, "deck": TRAINING })), &[]).await;
    assert_eq!(status, StatusCode::OK);
    let id = g["id"].as_str().unwrap().to_string();
    let uri = format!("/api/combat/games/{id}");
    let (status, b, _) = ctx.call("POST", &uri, Some(&fan), Some(json!({ "ply": 0, "attacker": 0, "target": 9 })), &[]).await;
    assert_eq!((status, err_code(&b)), (StatusCode::BAD_REQUEST, "INVALID_BODY"));
    let (status, b, _) = ctx.call("POST", &uri, Some(&fan), Some(json!({ "ply": 0, "attacker": 4, "target": 0 })), &[]).await;
    assert_eq!((status, b["game"]["ply"].clone(), b["reward"].clone()), (StatusCode::OK, json!(2), Value::Null));
    let (status, b, _) = ctx.call("POST", &uri, Some(&fan), Some(json!({ "forfeit": true })), &[]).await;
    assert_eq!((status, b["game"]["outcome"].clone(), b["reward"].clone()), (StatusCode::OK, json!("forfeit"), json!({ "badges": [], "levelUp": null })));
}

/// A collection without the creator's consent gives no playable card; once allowed its photos play; withdrawn, they leave
/// new decks and nothing is lost.
#[tokio::test]
async fn creator_consent() {
    let ctx = combat_ctx().await;
    let ph = photos(&ctx).await;
    for (id, _) in &ph[..3] {
        give(&ctx, &ctx.fan, id, 1, 0).await;
    }
    let v = get_combat(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!((v["cards"].clone(), v["notAllowed"].clone()), (json!([]), json!({ "photos": 3, "collections": 1 })));
    let with_photo = |id: &str| { let mut d = vec![format!("p:{id}")]; d.extend(TRAINING[..4].iter().map(|s| s.to_string())); d };
    assert_eq!(code(start_game(&ctx.p, &ctx.fan, 1, &with_photo(&ph[0].0)).await), ErrorCode::INVALID_INPUT);
    allow(&ctx, true).await;
    let v = get_combat(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(v["cards"].as_array().unwrap().iter().map(|c| c["photoId"].as_str().unwrap().to_string()).collect::<Vec<_>>(), ph[..3].iter().map(|p| p.0.clone()).collect::<Vec<_>>());
    let g = start_game(&ctx.p, &ctx.fan, 1, &with_photo(&ph[0].0)).await.unwrap();
    assert_eq!((g["player"][0]["kind"].clone(), g["player"][0]["atk"].clone()), (json!("photo"), json!(card_stats(&ctx.demo.series_id, ph[0].1).atk)));
    allow(&ctx, false).await;
    assert_eq!(get_combat(&ctx.p, &ctx.fan).await.unwrap()["cards"], json!([]));
    assert_eq!(code(start_game(&ctx.p, &ctx.fan, 1, &with_photo(&ph[1].0)).await), ErrorCode::INVALID_INPUT);
    assert_eq!(ctx.count("InventoryItem", &format!(r#""userId" = '{}'"#, ctx.fan)).await, 3);
    // Taken down, in review, not owned or a suspended collection: not playable.
    allow(&ctx, true).await;
    ctx.exec(&format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{}'"#, ph[0].0)).await;
    ctx.exec(&format!(r#"UPDATE "Photo" SET "pendingAt" = now() WHERE "id" = '{}'"#, ph[1].0)).await;
    assert_eq!(get_combat(&ctx.p, &ctx.fan).await.unwrap()["cards"].as_array().unwrap().len(), 1);
    for p in [&ph[0].0, &ph[1].0, &ph[3].0] {
        assert_eq!(code(start_game(&ctx.p, &ctx.fan, 1, &with_photo(p)).await), ErrorCode::INVALID_INPUT);
    }
    ctx.exec(&format!(r#"UPDATE "Series" SET "status" = 'SUSPENDED' WHERE "id" = '{}'"#, ctx.demo.series_id)).await;
    assert_eq!(get_combat(&ctx.p, &ctx.fan).await.unwrap()["cards"], json!([]));
}

/// A game in progress re-checks its photos: one taken down, sent to review, of a collection no longer allowed or no longer
/// public is shown without its photo, title or number; the frozen stats stay and the game goes on.
#[tokio::test]
async fn a_game_in_progress_rechecks_its_photos() {
    let ctx = combat_ctx().await;
    let ph = photos(&ctx).await;
    for (id, _) in &ph[..4] {
        give(&ctx, &ctx.fan, id, 1, 0).await;
    }
    allow(&ctx, true).await;
    let mut cards: Vec<String> = ph[..4].iter().map(|(id, _)| format!("p:{id}")).collect();
    cards.push("t:eclair".into());
    let g = start_game(&ctx.p, &ctx.fan, 1, &cards).await.unwrap();
    let id = g["id"].as_str().unwrap().to_string();
    let stats = |v: &Value| v.as_array().unwrap().iter().map(|f| (f["atk"].clone(), f["maxHp"].clone())).collect::<Vec<_>>();
    let shown = |v: &Value| v.as_array().unwrap().iter().map(|f| !f["photo"].is_null()).collect::<Vec<_>>();
    let frozen = stats(&g["player"]);
    assert_eq!(shown(&g["player"]), vec![true, true, true, true, false]);
    ctx.exec(&format!(r#"UPDATE "Photo" SET "hiddenAt" = now() WHERE "id" = '{}'"#, ph[0].0)).await;
    ctx.exec(&format!(r#"UPDATE "Photo" SET "pendingAt" = now() WHERE "id" = '{}'"#, ph[1].0)).await;
    let v = get_combat(&ctx.p, &ctx.fan).await.unwrap()["active"].clone();
    assert_eq!(shown(&v["player"]), vec![false, false, true, true, false]);
    assert_eq!((v["player"][0]["name"].clone(), v["player"][1]["name"].clone()), (json!("?"), json!("?")));
    assert_eq!(stats(&v["player"]), frozen);
    allow(&ctx, false).await;
    assert_eq!(shown(&get_combat(&ctx.p, &ctx.fan).await.unwrap()["active"]["player"]), vec![false; 5]);
    allow(&ctx, true).await;
    ctx.exec(&format!(r#"UPDATE "Series" SET "status" = 'SUSPENDED' WHERE "id" = '{}'"#, ctx.demo.series_id)).await;
    let r = play_move(&ctx.p, &ctx.fan, &id, PlayInput::Move { ply: 0, attacker: 4, target: 0 }).await.unwrap();
    assert_eq!(shown(&r["game"]["player"]), vec![false; 5]);
    assert_eq!((r["game"]["ply"].clone(), stats(&r["game"]["player"])), (json!(2), frozen));
}

/// A new game racing the move that finishes the previous one never rewrites its result nor loses progress: the finished
/// game keeps WON (or the move is refused and the game is FORFEIT), and played / wins count every finished game once.
#[tokio::test]
async fn a_new_game_racing_the_last_move() {
    let ctx = combat_ctx().await;
    let strong = vec![Stats { atk: 100, hp: 100 }; 5];
    let weak = vec![Stats { atk: 1, hp: 1 }; 5];
    for _ in 0..6 {
        let g = start_game(&ctx.p, &ctx.fan, 1, &deck(&TRAINING)).await.unwrap();
        let id = g["id"].as_str().unwrap().to_string();
        let seed = combat_seed(&ctx.p.settings.seed_master_key().unwrap(), &id);
        let mut s = new_game(&strong, &weak).unwrap();
        while s.hp[1].iter().filter(|h| **h > 0).count() > 1 {
            let t = s.hp[1].iter().position(|h| *h > 0).unwrap() as i64;
            s = play_turn(&s, 0, t, &seed).unwrap();
        }
        let player: Vec<Value> = (0..5).map(|i| json!({ "ref": format!("t:x{i}"), "kind": "training", "key": "x", "atk": 100, "hp": 100 })).collect();
        let decks = json!({ "player": player, "trainer": vec![json!({ "atk": 1, "hp": 1 }); 5] });
        sqlx::query(r#"UPDATE "CombatGame" SET "decks" = $2, "moves" = $3 WHERE "id" = $1"#)
            .bind(&id)
            .bind(&decks)
            .bind(serde_json::to_value(&s.moves).unwrap())
            .execute(ctx.pool())
            .await
            .unwrap();
        let target = s.hp[1].iter().position(|h| *h > 0).unwrap() as i64;
        let deck_cards = deck(&TRAINING);
        let (moved, started) = tokio::join!(
            play_move(&ctx.p, &ctx.fan, &id, PlayInput::Move { ply: s.moves.len() as i64, attacker: 0, target }),
            start_game(&ctx.p, &ctx.fan, 1, &deck_cards),
        );
        assert!(started.is_ok());
        let status: String = ctx.scalar(&format!(r#"SELECT "status"::text FROM "CombatGame" WHERE "id" = '{id}'"#)).await;
        assert_eq!(status, if moved.is_ok() { "WON" } else { "FORFEIT" });
        let finished = ctx.count("CombatGame", &format!(r#""userId" = '{}' AND "status" <> 'ACTIVE'"#, ctx.fan)).await;
        let won = ctx.count("CombatGame", &format!(r#""userId" = '{}' AND "status" = 'WON'"#, ctx.fan)).await;
        let (played, wins): (i32, i32) = sqlx::query_as(r#"SELECT "played", "wins" FROM "CombatProgress" WHERE "userId" = $1"#).bind(&ctx.fan).fetch_one(ctx.pool()).await.unwrap();
        assert_eq!((i64::from(played), i64::from(wins)), (finished, won));
        let active: String = ctx.scalar(&format!(r#"SELECT "id" FROM "CombatGame" WHERE "userId" = '{}' AND "status" = 'ACTIVE'"#, ctx.fan)).await;
        play_move(&ctx.p, &ctx.fan, &active, PlayInput::Forfeit).await.unwrap();
    }
}

/// A foil copy and the rarity change nothing: the stats are those of the public hash; foil stays a visual flag.
#[tokio::test]
async fn foil_and_rarity_give_the_same_stats() {
    let ctx = combat_ctx().await;
    allow(&ctx, true).await;
    let ph = photos(&ctx).await;
    give(&ctx, &ctx.fan, &ph[0].0, 2, 2).await;
    give(&ctx, &ctx.fan, &ph[1].0, 1, 0).await;
    let stats = |v: &Value| v["cards"].as_array().unwrap().iter().map(|c| (c["atk"].as_i64().unwrap(), c["hp"].as_i64().unwrap())).collect::<Vec<_>>();
    let before = get_combat(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(stats(&before), ph[..2].iter().map(|p| { let s = card_stats(&ctx.demo.series_id, p.1); (s.atk, s.hp) }).collect::<Vec<_>>());
    assert_eq!(before["cards"][0]["foil"], true);
    ctx.exec(&format!(r#"UPDATE "InventoryItem" SET "foils" = 0 WHERE "photoId" = '{}'"#, ph[0].0)).await;
    ctx.exec(&format!(r#"UPDATE "Photo" SET "rarity" = 'LEGENDARY' WHERE "id" = '{}'"#, ph[1].0)).await;
    let after = get_combat(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(stats(&after), stats(&before));
    assert_eq!(after["cards"][0]["foil"], false);
    assert_ne!(after["cards"][1]["rarity"]["label"], before["cards"][1]["rarity"]["label"]);
}

/// Training cards only: the server answers for the trainer, refuses replays of a turn, illegal moves and others' games;
/// the seed is committed by its hash.
#[tokio::test]
async fn games_are_replayed_and_validated() {
    let ctx = combat_ctx().await;
    let g = start_game(&ctx.p, &ctx.fan, 1, &deck(&TRAINING)).await.unwrap();
    let id = g["id"].as_str().unwrap().to_string();
    assert_eq!((g["status"].clone(), g["ply"].clone(), g["seed"].clone(), g["trainer"]["key"].clone()), (json!("ACTIVE"), json!(0), Value::Null, json!("capucine")));
    assert_eq!(g["seedHash"], json!(hash_combat_seed(&combat_seed(&ctx.p.settings.seed_master_key().unwrap(), &id))));
    let r = play_move(&ctx.p, &ctx.fan, &id, PlayInput::Move { ply: 0, attacker: 4, target: 0 }).await.unwrap();
    assert_eq!(r["game"]["log"].as_array().unwrap().iter().map(|e| e["side"].clone()).collect::<Vec<_>>(), vec![json!(0), json!(1)]);
    assert_eq!(code(play_move(&ctx.p, &ctx.fan, &id, PlayInput::Move { ply: 0, attacker: 4, target: 0 }).await), ErrorCode::IDEMPOTENCY_CONFLICT);
    assert_eq!(code(play_move(&ctx.p, &ctx.fan, &id, PlayInput::Move { ply: 2, attacker: 7, target: 0 }).await), ErrorCode::INVALID_INPUT);
    let bob = ctx.member("bob@test.local", "bob", true).await;
    assert_eq!(code(play_move(&ctx.p, &bob, &id, PlayInput::Move { ply: 2, attacker: 0, target: 0 }).await), ErrorCode::NOT_FOUND);
    // A stored log altered by hand no longer replays.
    let moves: Value = ctx.scalar(&format!(r#"SELECT "moves" FROM "CombatGame" WHERE "id" = '{id}'"#)).await;
    let mut m: Vec<Move> = serde_json::from_value(moves).unwrap();
    m[1].target = (m[1].target + 1) % 5;
    sqlx::query(r#"UPDATE "CombatGame" SET "moves" = $2 WHERE "id" = $1"#).bind(&id).bind(serde_json::to_value(&m).unwrap()).execute(ctx.pool()).await.unwrap();
    assert_eq!(code(play_move(&ctx.p, &ctx.fan, &id, PlayInput::Move { ply: 2, attacker: 0, target: 0 }).await), ErrorCode::INVALID_INPUT);
    assert_eq!(code(get_combat(&ctx.p, &ctx.fan).await), ErrorCode::INVALID_INPUT);
}

/// One game at a time (a new one gives the last up); trainers unlock in order; 5 different cards.
#[tokio::test]
async fn one_game_at_a_time_and_trainers_in_order() {
    let ctx = combat_ctx().await;
    assert_eq!(code(start_game(&ctx.p, &ctx.fan, 2, &deck(&TRAINING)).await), ErrorCode::FORBIDDEN);
    assert_eq!(code(start_game(&ctx.p, &ctx.fan, 1, &deck(&["t:rempart", "t:garde", "t:equilibre", "t:elan", "t:rempart"])).await), ErrorCode::INVALID_INPUT);
    let a = start_game(&ctx.p, &ctx.fan, 1, &deck(&TRAINING)).await.unwrap();
    let b = start_game(&ctx.p, &ctx.fan, 1, &deck(&TRAINING)).await.unwrap();
    assert_eq!(ctx.scalar::<String>(&format!(r#"SELECT "status"::text FROM "CombatGame" WHERE "id" = '{}'"#, a["id"].as_str().unwrap())).await, "FORFEIT");
    let v = get_combat(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!(v["active"]["id"], b["id"]);
    assert_eq!((v["progress"]["played"].clone(), v["progress"]["wins"].clone()), (json!(1), json!(0)));
}

/// A finished game reveals its seed, and its stored log replays to the stored result.
#[tokio::test]
async fn a_finished_game_reveals_its_seed() {
    let ctx = combat_ctx().await;
    let g = start_game(&ctx.p, &ctx.fan, 1, &deck(&TRAINING)).await.unwrap();
    let id = g["id"].as_str().unwrap();
    let end = play_out(&ctx, &ctx.fan, id).await;
    let seed = combat_seed(&ctx.p.settings.seed_master_key().unwrap(), id);
    assert_eq!(end["game"]["seed"], json!(seed));
    let (decks, moves, status, finished): (Value, Value, String, bool) =
        sqlx::query_as(r#"SELECT "decks", "moves", "status"::text, "finishedAt" IS NOT NULL FROM "CombatGame" WHERE "id" = $1"#).bind(id).fetch_one(ctx.pool()).await.unwrap();
    assert!(finished);
    let st = |v: &Value| serde_json::from_value::<Vec<Stats>>(v.clone()).unwrap();
    assert_eq!(st(&decks["trainer"]), trainer_of(1).unwrap().deck.to_vec());
    let r = replay(&st(&decks["player"]), &st(&decks["trainer"]), &serde_json::from_value::<Vec<Move>>(moves).unwrap(), &seed).unwrap();
    assert_eq!(r.outcome.unwrap().as_str().to_uppercase(), status);
}

/// Winning grants badges and the next trainer, and nothing else anywhere (purchases, openings, éclats, subscriptions,
/// invoices, beta points, copies, draw seeds, play money all unchanged); losing or giving up takes nothing.
#[tokio::test]
async fn wins_only_grant_badges_and_levels() {
    let ctx = combat_ctx().await;
    allow(&ctx, true).await;
    let ph = photos(&ctx).await;
    give(&ctx, &ctx.fan, &ph[0].0, 3, 1).await;
    let before = value_tables(&ctx, &ctx.fan).await;
    let strong = deck(&["t:eclair", "t:elan", "t:equilibre", "t:garde", "t:rempart"]);
    let mut won = false;
    for _ in 0..3 {
        let g = start_game(&ctx.p, &ctx.fan, 1, &strong).await.unwrap();
        let end = play_out(&ctx, &ctx.fan, g["id"].as_str().unwrap()).await;
        if end["game"]["outcome"] == "won" {
            won = true;
            assert_eq!(end["reward"]["levelUp"], json!({ "level": 2, "trainer": "Basile" }));
            let keys: Vec<&str> = end["reward"]["badges"].as_array().unwrap().iter().map(|b| b["key"].as_str().unwrap()).collect();
            assert!(keys.contains(&"first-win") && keys.contains(&"trainer-1"));
            assert_eq!(end["reward"].as_object().unwrap().keys().collect::<Vec<_>>(), vec!["badges", "levelUp"]);
            break;
        }
    }
    assert!(won);
    let (level, wins): (i32, i32) = sqlx::query_as(r#"SELECT "level", "wins" FROM "CombatProgress" WHERE "userId" = $1"#).bind(&ctx.fan).fetch_one(ctx.pool()).await.unwrap();
    assert_eq!((level, wins), (2, 1));
    let g = start_game(&ctx.p, &ctx.fan, 1, &[format!("p:{}", ph[0].0), "t:garde".into(), "t:equilibre".into(), "t:elan".into(), "t:eclair".into()]).await.unwrap();
    let r = play_move(&ctx.p, &ctx.fan, g["id"].as_str().unwrap(), PlayInput::Forfeit).await.unwrap();
    assert_eq!(r["reward"], json!({ "badges": [], "levelUp": null }));
    assert_eq!(value_tables(&ctx, &ctx.fan).await, before);
}

/// Unavailable during a self-exclusion: a calm overview with nothing else, and SELF_EXCLUDED with the combat message.
#[tokio::test]
async fn self_exclusion_pauses_combat() {
    let ctx = combat_ctx().await;
    let g = start_game(&ctx.p, &ctx.fan, 1, &deck(&TRAINING)).await.unwrap();
    ctx.exec(&format!(r#"UPDATE "User" SET "selfExcludedUntil" = now() + interval '7 days' WHERE "id" = '{}'"#, ctx.fan)).await;
    let v = get_combat(&ctx.p, &ctx.fan).await.unwrap();
    assert_eq!((v["available"].clone(), v["cards"].clone(), v["training"].clone(), v["active"].clone()), (json!(false), json!([]), json!([]), Value::Null));
    assert!(v["selfExcludedUntil"].as_str().unwrap().ends_with('Z'));
    assert_eq!(code(start_game(&ctx.p, &ctx.fan, 1, &deck(&TRAINING)).await), ErrorCode::SELF_EXCLUDED);
    let err = play_move(&ctx.p, &ctx.fan, g["id"].as_str().unwrap(), PlayInput::Forfeit).await.unwrap_err();
    assert_eq!((err.code(), err.message()), (Some(ErrorCode::SELF_EXCLUDED), "Card combat is paused during your self-exclusion. Your collection stays as it is.".into()));
    let fan = ctx.cookie(&ctx.fan).await;
    let (status, b, _) = ctx.call("POST", "/api/combat/games", Some(&fan), Some(json!({ "trainer": 1, "deck": TRAINING })), &[]).await;
    assert_eq!((status, err_code(&b)), (StatusCode::FORBIDDEN, "SELF_EXCLUDED"));
}

/// A verified age is needed while age verification is on.
#[tokio::test]
async fn needs_a_verified_age() {
    let ctx = combat_ctx().await;
    let minor = ctx.member("unverified@test.local", "unverified", false).await;
    let v = get_combat(&ctx.p, &minor).await.unwrap();
    assert_eq!((v["available"].clone(), v["ageRequired"].clone()), (json!(false), json!(true)));
    assert_eq!(code(start_game(&ctx.p, &minor, 1, &deck(&TRAINING)).await), ErrorCode::AGE_NOT_VERIFIED);
}
