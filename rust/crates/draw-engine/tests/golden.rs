//! # Feature: draws dealt by the Node service stay verifiable after the migration
//!
//! Members can re-check every draw ever made with a revealed seed. That only holds if the Rust engine computes
//! **exactly** the numbers the TypeScript engine computed, bit for bit: one rounding difference and an old draw would
//! show up as tampered.
//!
//! ## What is tested
//! Every function of the engine against `golden.json`: HMAC floats (72 inputs), server seed derivation and hashes,
//! legendary chance and rolled rarity (3 796 cases over 4 configurations and 13 pity states), craft costs, config
//! validation, effects levels, 420 chained draws (rarity, photo, "new" flag, foil, pity before each draw), 200 000-draw
//! simulations, the foil chance and the spare copies (regular and foil) of a holding.
//!
//! ## How
//! `golden.json` is produced by running the TypeScript code itself (`npx tsx rust/tools/gen-golden.ts` from the
//! repository root): the expected values are not hand-written. Floats are compared with `==`, not with a tolerance
//! (`serde_json`'s `float_roundtrip` parses them exactly). Regenerate the file whenever the TypeScript engine changes.

use std::collections::{HashMap, HashSet};

use draw_engine::config::{case_craft_cost, DrawConfig, ShardConfig};
use draw_engine::engine::{legendary_chance, next_pity, pick_photo, roll_rarity, simulate, Pity};
use draw_engine::fairness::{derive_server_seed, draw_floats, hash_seed};
use draw_engine::foil::{is_foil, spare_foils, spare_regular, FOIL_CHANCE};
use draw_engine::rarity::fx_level;
use serde_json::Value;

mod common;
use common::mulberry;

fn golden() -> Value {
    serde_json::from_str(include_str!("golden.json")).unwrap()
}

fn configs(g: &Value) -> HashMap<String, DrawConfig> {
    g["configs"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), DrawConfig::parse(v).unwrap())).collect()
}

fn pity(v: &Value) -> Pity {
    serde_json::from_value(v.clone()).unwrap()
}

/// u1/u2/u3 of HMAC-SHA256(serverSeed, "clientSeed:nonce") are those of Node, for 3 seeds × 3 client seeds × 8 nonces.
#[test]
fn draw_floats_match_the_typescript_hmac() {
    for v in golden()["fairness"].as_array().unwrap() {
        let (u1, u2, u3) = draw_floats(v["serverSeed"].as_str().unwrap(), v["clientSeed"].as_str().unwrap(), v["nonce"].as_i64().unwrap());
        assert_eq!((u1, u2, u3), (v["u1"].as_f64().unwrap(), v["u2"].as_f64().unwrap(), v["u3"].as_f64().unwrap()), "{v}");
    }
}

/// HMAC(master key, "onlycase-server-seed:salt") and its SHA-256 are those of Node.
#[test]
fn server_seeds_and_hashes_match() {
    for v in golden()["derive"].as_array().unwrap() {
        let seed = derive_server_seed(v["masterKey"].as_str().unwrap(), v["salt"].as_str().unwrap());
        assert_eq!(seed, v["seed"].as_str().unwrap());
        assert_eq!(hash_seed(&seed), v["hash"].as_str().unwrap());
    }
}

/// For every (configuration, pity, u): same legendary chance (to the last bit) and same rarity.
#[test]
fn legendary_chances_and_rarities_match() {
    let g = golden();
    let cfgs = configs(&g);
    for v in g["rolls"].as_array().unwrap() {
        let cfg = &cfgs[v["config"].as_str().unwrap()];
        let p = pity(&v["pity"]);
        let u = v["u"].as_f64().unwrap();
        assert_eq!(legendary_chance(p, cfg), v["chance"].as_f64().unwrap(), "{v}");
        assert_eq!(roll_rarity(u, p, cfg), v["rarity"].as_u64().unwrap() as usize, "{v}");
    }
}

/// Same craft cost for each of 4 odds × 4 shard configurations.
#[test]
fn craft_costs_match() {
    let g = golden();
    let cfgs = configs(&g);
    for v in g["craftCosts"].as_array().unwrap() {
        let shards = ShardConfig::parse(&g["shardConfigs"][v["shards"].as_str().unwrap()]).unwrap();
        let cost = case_craft_cost(&cfgs[v["config"].as_str().unwrap()], &shards);
        assert_eq!(i64::from(cost), v["cost"].as_i64().unwrap(), "{v}");
    }
}

/// Replays whole sequences the way fulfilment does (rarity from u1 and the pity, photo from u2 and the evolving
/// collection): every step gives the same pity, rarity, photo and "new" flag as in TypeScript.
#[test]
fn whole_draw_sequences_replay_identically() {
    let g = golden();
    let cfgs = configs(&g);
    for s in g["sequences"].as_array().unwrap() {
        let cfg = &cfgs[s["config"].as_str().unwrap()];
        let photos: Vec<(String, usize)> = s["photos"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| (p["id"].as_str().unwrap().to_string(), p["rarity"].as_u64().unwrap() as usize))
            .collect();
        let (server_seed, client_seed) = (s["serverSeed"].as_str().unwrap(), s["clientSeed"].as_str().unwrap());
        let mut owned: HashSet<String> = HashSet::new();
        let mut p = Pity::default();
        for step in s["steps"].as_array().unwrap() {
            let nonce = step["nonce"].as_i64().unwrap();
            assert_eq!(p, pity(&step["pityBefore"]), "pity before nonce {nonce}");
            let (u1, u2, u3) = draw_floats(server_seed, client_seed, nonce);
            assert_eq!(is_foil(u3, FOIL_CHANCE), step["foil"].as_bool().unwrap(), "foil at nonce {nonce}");
            let rarity = roll_rarity(u1, p, cfg);
            assert_eq!(rarity, step["rarity"].as_u64().unwrap() as usize, "rarity at nonce {nonce}");
            let pool: Vec<&(String, usize)> = photos.iter().filter(|(_, r)| *r == rarity).collect();
            let (id, _) = pick_photo(u2, &pool, |(id, _)| owned.contains(id)).unwrap();
            assert_eq!(id, step["photoId"].as_str().unwrap(), "photo at nonce {nonce}");
            assert_eq!(owned.insert(id.clone()), step["isNew"].as_bool().unwrap(), "isNew at nonce {nonce}");
            p = next_pity(p, rarity, cfg);
        }
    }
}

/// 200 000 draws from the same generator: same count per rarity, same gaps between legendaries.
#[test]
fn simulations_give_the_same_counts() {
    let g = golden();
    let cfgs = configs(&g);
    for v in g["simulations"].as_array().unwrap() {
        let sim = simulate(&cfgs[v["config"].as_str().unwrap()], v["draws"].as_u64().unwrap() as usize, mulberry(1));
        let counts: Vec<u64> = v["counts"].as_array().unwrap().iter().map(|c| c.as_u64().unwrap()).collect();
        assert_eq!(sim.counts.iter().map(|c| *c as u64).collect::<Vec<_>>(), counts);
        assert_eq!(sim.legendary_gaps.iter().map(|g| i64::from(*g)).sum::<i64>(), v["gapsSum"].as_i64().unwrap());
        assert_eq!(i64::from(*sim.legendary_gaps.iter().max().unwrap()), v["gapsMax"].as_i64().unwrap());
    }
}

/// zod and `DrawConfig::validate` agree on every configuration of the list, valid or not.
#[test]
fn config_validation_accepts_and_rejects_the_same_configs() {
    for v in golden()["validations"].as_array().unwrap() {
        assert_eq!(DrawConfig::parse(&v["config"]).is_ok(), v["valid"].as_bool().unwrap(), "{}", v["config"]);
    }
}

/// Same effects level for every (index, count) from 1 to 7 rarities.
#[test]
fn effects_levels_match() {
    for v in golden()["fxLevels"].as_array().unwrap() {
        let level = fx_level(v["index"].as_u64().unwrap() as usize, v["count"].as_u64().unwrap() as usize);
        assert_eq!(u64::from(level), v["level"].as_u64().unwrap(), "{v}");
    }
}

/// The foil chance, and the spare copies (regular and foil) of every holding up to 6 copies, are those of TypeScript.
#[test]
fn foil_chance_and_spares_match() {
    assert_eq!(FOIL_CHANCE, golden()["foilChance"].as_f64().unwrap());
    for v in golden()["spares"].as_array().unwrap() {
        let (q, f) = (v["quantity"].as_i64().unwrap() as i32, v["foils"].as_i64().unwrap() as i32);
        assert_eq!(spare_regular(q, f), v["regular"].as_i64().unwrap() as i32, "{v}");
        assert_eq!(spare_foils(q, f), v["foil"].as_i64().unwrap() as i32, "{v}");
    }
}
