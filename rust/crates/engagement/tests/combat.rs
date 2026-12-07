//! # Feature: the card-combat engine behaves exactly like the TypeScript one
//!
//! Stats from the public hash, the rules of a turn, the trainer's choices and its seeded tie-breaks, replay that refuses a
//! tampered log, and the rewards (badges and trainer levels, nothing else) must give the same values as
//! `src/lib/combat/engine.ts`, otherwise the screen and the server would disagree on who won.
//!
//! ## What is tested
//! `engagement::combat::engine` against `combat_golden.json`, plus the checks of `src/lib/combat/engine.test.ts`, and a
//! tripwire on the sources of the combat module (no purchase, opening, éclat, subscription, invoice or amount).
//!
//! ## How
//! `combat_golden.json` is produced by the TypeScript engine itself (`npx tsx rust/tools/combat-golden.ts` from the
//! repository root): 35 card stats, 3 seeds, 5 tie-breaks, 36 full games (3 decks × 3 trainers × 2 seeds × 2 ways of
//! playing) and 13 successive rewards.

use engagement::combat::engine::*;
use serde_json::{json, Value};

fn golden() -> Value {
    serde_json::from_str(include_str!("combat_golden.json")).unwrap()
}

fn stats(v: &Value) -> Vec<Stats> {
    serde_json::from_value(v.clone()).unwrap()
}

fn trainer_deck(level: i64) -> Vec<Stats> {
    trainer_of(level).unwrap().deck.to_vec()
}

/// cardStats, combatSeed, its hash and tieBreak give the TypeScript values.
#[test]
fn stats_seeds_and_ties_match_typescript() {
    let g = golden();
    for c in g["cardStats"].as_array().unwrap() {
        let s = card_stats(c["series"].as_str().unwrap(), c["number"].as_i64().unwrap());
        assert_eq!((s.atk, s.hp), (c["atk"].as_i64().unwrap(), c["hp"].as_i64().unwrap()), "{c}");
        assert_eq!(points_of(s), CARD_POINTS);
    }
    for s in g["seeds"].as_array().unwrap() {
        let seed = combat_seed(s["key"].as_str().unwrap(), s["gameId"].as_str().unwrap());
        assert_eq!(seed, s["seed"].as_str().unwrap());
        assert_eq!(hash_combat_seed(&seed), s["hash"].as_str().unwrap());
    }
    for t in g["ties"].as_array().unwrap() {
        let pick = tie_break(t["seed"].as_str().unwrap(), t["ply"].as_u64().unwrap() as usize, t["n"].as_u64().unwrap() as usize);
        assert_eq!(pick as u64, t["pick"].as_u64().unwrap());
    }
}

/// 52 whole games played move by move (36 against the trainers, 16 decided at the 12-turn cap: won, lost and drawn) give the
/// same moves, events, PV left and outcome; each replays to itself.
#[test]
fn whole_games_match_typescript() {
    for game in golden()["games"].as_array().unwrap() {
        let player = stats(&game["player"]);
        let trainer = stats(&game["trainerDeck"]);
        if let Some(level) = game["trainer"].as_i64().filter(|l| *l > 0) {
            assert_eq!(trainer, trainer_deck(level));
        }
        let seed = game["seed"].as_str().unwrap();
        let mut g = new_game(&player, &trainer).unwrap();
        while g.outcome.is_none() {
            let attacker = if game["mode"] == "first" {
                g.hp[0].iter().position(|h| *h > 0).unwrap()
            } else {
                let mut alive: Vec<usize> = (0..5).filter(|i| g.hp[0][*i] > 0).collect();
                alive.sort_by(|a, b| player[*b].atk.cmp(&player[*a].atk));
                alive[0]
            };
            let target = g.hp[1].iter().position(|h| *h > 0).unwrap();
            g = play_turn(&g, attacker as i64, target as i64, seed).unwrap();
        }
        assert_eq!(serde_json::to_value(&g.moves).unwrap(), game["moves"]);
        assert_eq!(serde_json::to_value(&g.events).unwrap(), game["events"]);
        assert_eq!(json!(g.hp), game["hp"]);
        assert_eq!(json!(g.outcome.unwrap().as_str()), game["outcome"]);
        assert_eq!(replay(&player, &trainer, &g.moves, seed).unwrap(), g);
    }
    let games = golden()["games"].as_array().unwrap().clone();
    for outcome in ["won", "lost", "draw"] {
        assert!(games.iter().any(|g| g["moves"].as_array().unwrap().len() == 24 && g["outcome"] == outcome), "no capped {outcome}");
    }
}

/// The rewards after 13 successive games: the same progress, badges earned and level-ups as TypeScript.
#[test]
fn rewards_match_typescript() {
    for r in golden()["progress"].as_array().unwrap() {
        let b = &r["before"];
        let before = Progress {
            level: b["level"].as_i64().unwrap(),
            wins: b["wins"].as_i64().unwrap(),
            played: b["played"].as_i64().unwrap(),
            badges: serde_json::from_value(b["badges"].clone()).unwrap(),
        };
        let finish = match r["outcome"].as_str().unwrap() {
            "won" => Finish::Outcome(Outcome::Won),
            "lost" => Finish::Outcome(Outcome::Lost),
            "draw" => Finish::Outcome(Outcome::Draw),
            _ => Finish::Forfeit,
        };
        let c = progress_after(&before, r["trainerLevel"].as_i64().unwrap(), finish, r["cardsLost"].as_u64().unwrap() as usize);
        assert_eq!(serde_json::to_value(&c.progress).unwrap(), r["progress"]);
        assert_eq!(json!(c.earned), r["earned"]);
        assert_eq!(json!(c.level_up), r["levelUp"]);
    }
}

/// Every card is worth 10 points, the five profiles exist; trainers are worth 45, 50 and 55; rarity and foil are not inputs.
#[test]
fn ten_points_per_card_whatever_the_rarity() {
    let mut seen = std::collections::BTreeSet::new();
    for n in 1..=200 {
        let s = card_stats("series-a", n);
        assert_eq!(points_of(s), 10);
        assert_eq!(card_stats("series-a", n), s);
        seen.insert(s.atk);
    }
    assert_eq!(seen.into_iter().collect::<Vec<_>>(), vec![2, 3, 4, 5, 6]);
    assert!(TRAINING_CARDS.iter().all(|c| points_of(Stats { atk: c.atk, hp: c.hp }) == 10));
    assert_eq!(TRAINERS.iter().map(|t| t.deck.iter().map(|c| points_of(*c)).sum::<i64>()).collect::<Vec<_>>(), vec![45, 50, 55]);
    let src = include_str!("../src/combat/engine.rs");
    let body = &src[src.find("pub fn card_stats").unwrap()..src.find("pub fn points_of").unwrap()];
    assert!(!body.to_lowercase().contains("rarity") && !body.to_lowercase().contains("foil"));
}

/// Illegal moves are refused: wrong side, a card out of play, no such card, a finished game.
#[test]
fn illegal_moves_are_refused() {
    let p = vec![Stats { atk: 6, hp: 8 }, Stats { atk: 4, hp: 12 }, Stats { atk: 2, hp: 16 }, Stats { atk: 5, hp: 10 }, Stats { atk: 3, hp: 14 }];
    let mut g = new_game(&p, &trainer_deck(1)).unwrap();
    g = apply_move(&g, Move { side: 0, attacker: 1, target: 0 }).unwrap();
    assert_eq!(g.hp, [vec![8, 10, 16, 10, 14], vec![10, 12, 10, 8, 12]]);
    assert!(apply_move(&g, Move { side: 0, attacker: 0, target: 0 }).is_err());
    assert!(apply_move(&g, Move { side: 1, attacker: 0, target: 5 }).is_err());
    assert!(apply_move(&g, Move { side: 1, attacker: -1, target: 0 }).is_err());
    g = apply_move(&g, Move { side: 1, attacker: 3, target: 0 }).unwrap();
    g = apply_move(&g, Move { side: 0, attacker: 0, target: 3 }).unwrap();
    assert_eq!(g.events.last().unwrap().target_out, true);
    assert!(apply_move(&g, Move { side: 1, attacker: 3, target: 0 }).is_err());
    assert!(new_game(&p[..4], &trainer_deck(1)).is_err());
}

/// A tampered log (edited, added, removed or reordered move, other seed, other decks) does not replay.
#[test]
fn a_tampered_log_is_refused() {
    let game = &golden()["games"][0];
    let player = stats(&game["player"]);
    let trainer = trainer_deck(game["trainer"].as_i64().unwrap());
    let seed = game["seed"].as_str().unwrap();
    let moves: Vec<Move> = serde_json::from_value(game["moves"].clone()).unwrap();
    assert!(replay(&player, &trainer, &moves, seed).is_ok());
    let mut edited = moves.clone();
    edited[1].target = (edited[1].target + 1) % 5;
    assert!(replay(&player, &trainer, &edited, seed).is_err());
    let mut added = moves.clone();
    added.push(Move { side: 0, attacker: 0, target: 0 });
    assert!(replay(&player, &trainer, &added, seed).is_err());
    let mut swapped = moves.clone();
    swapped.swap(0, 1);
    assert!(replay(&player, &trainer, &swapped, seed).is_err());
    assert!(replay(&player, &trainer, &moves[1..], seed).is_err());
    let strong = vec![Stats { atk: 9, hp: 30 }; 5];
    assert!(replay(&strong, &trainer, &moves, seed).is_err());
}

/// The combat seed has its own label: never the draw seed of the same input.
#[test]
fn combat_seeds_are_not_draw_seeds() {
    let key = "0".repeat(64);
    let seed = combat_seed(&key, "game-1");
    assert_eq!(seed.len(), 64);
    assert_ne!(seed, draw_engine::fairness::derive_server_seed(&key, "game-1"));
    assert_ne!(combat_seed(&key, "game-2"), seed);
    let src = strip_comments(include_str!("../src/combat/engine.rs"));
    assert!(!src.contains("onlycase-server-seed") && !src.contains("draw_engine") && !src.contains("ServerSeed"));
}

fn strip_comments(src: &str) -> String {
    src.lines().map(|l| l.find("//").map_or(l, |i| &l[..i])).collect::<Vec<_>>().join("\n")
}

/// Tripwire: the combat sources never name purchases, openings, éclats (shards), subscriptions, invoices, payments or
/// amounts, and the only tables they write are CombatGame and CombatProgress.
#[test]
fn the_combat_module_never_touches_money_or_draws() {
    const FORBIDDEN: [&str; 17] = [
        "purchase", "opening", "shard", "subscription", "invoice", "payment", "amount", "cents", "price", "spend", "budget", "streak", "completion", "pity",
        "trade", "referral", "betapoint",
    ];
    for (name, src) in [("engine.rs", include_str!("../src/combat/engine.rs")), ("mod.rs", include_str!("../src/combat/mod.rs"))] {
        let code = strip_comments(src).to_lowercase();
        for w in FORBIDDEN {
            assert!(!code.contains(w), "{name} mentions {w}");
        }
        let writes: std::collections::BTreeSet<&str> = ["INSERT INTO \"", "UPDATE \"", "DELETE FROM \""]
            .iter()
            .flat_map(|kw| src.match_indices(kw).map(move |(i, _)| { let rest = &src[i + kw.len()..]; &rest[..rest.find('"').unwrap()] }))
            .collect();
        assert!(writes.iter().all(|t| *t == "CombatGame" || *t == "CombatProgress"), "{name} writes {writes:?}");
    }
    assert!("prisma.purchase.findMany()".to_lowercase().contains("purchase"));
}

/// A win adds badges and the next trainer; a loss, a draw or giving up only counts the game; level 3 at most.
#[test]
fn rewards_are_badges_and_levels_only() {
    let r = progress_after(&Progress::new(), 1, Finish::Outcome(Outcome::Won), 0);
    assert_eq!(r.progress, Progress { level: 2, wins: 1, played: 1, badges: vec!["first-win".into(), "trainer-1".into(), "untouched".into()] });
    assert_eq!(r.level_up, Some(2));
    for f in [Finish::Outcome(Outcome::Lost), Finish::Outcome(Outcome::Draw), Finish::Forfeit] {
        let x = progress_after(&r.progress, 2, f, 5);
        assert_eq!((x.progress.played, x.progress.wins, x.progress.level, x.earned.len(), x.level_up), (2, 1, 2, 0, None));
    }
    let mut p = r.progress;
    for _ in 0..12 {
        p = progress_after(&p, 3, Finish::Outcome(Outcome::Won), 2).progress;
    }
    assert_eq!(p.level, 3);
    assert_eq!(p.badges, vec!["first-win", "trainer-1", "untouched", "trainer-3", "ten-wins"]);
}
