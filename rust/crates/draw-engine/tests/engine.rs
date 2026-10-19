//! # Feature: the odds of a case opening (pity system)
//!
//! Each case has base rates per rarity, plus two protections for the player:
//! - **legendary pity**: after `softStart` openings without the top rarity, its chance grows by `softStep` per opening
//!   (soft pity); at the `hard`-th opening it is certain (hard pity);
//! - **"rare or better" guarantee**: at least one rarity from `rareFrom` upwards every `rareEvery` openings.
//!
//! Within the drawn rarity, the photo is picked uniformly **among the photos the player does not own yet**
//! (anti-duplicate); only when they own them all does a duplicate come out.
//!
//! ## What is tested
//! `legendary_chance`, `roll_rarity`, `next_pity`, `pick_photo` and `simulate` (src/engine.rs), with the default
//! 5-rarity configuration (60 / 25 / 10 / 4 / 1 %, soft pity from 76, hard pity at 90, Rare+ every 10) and with
//! custom 2- and 3-rarity configurations.
//!
//! ## How
//! - Exact values at the boundaries: the uniform number `u` is chosen just below or above each threshold.
//! - Guarantees are checked by sweeping `u` over [0, 1) or over 100 000 seeded draws (`mulberry`, the generator of the
//!   TypeScript tests), and asserting no run ever exceeds the guaranteed length.
//! - Observed rates come from 400 000 simulated draws, compared with the rates measured over 3 million draws.
//!
//! Exact parity with the TypeScript engine is covered separately by `golden.rs`.

mod common;

use common::{mulberry, pity};
use draw_engine::config::{PityConfig, COMMON, EPIC, LEGENDARY, RARE, UNCOMMON};
use draw_engine::{legendary_chance, next_pity, pick_photo, roll_rarity, simulate, DrawConfig, Pity};

fn default_cfg() -> DrawConfig {
    DrawConfig::default_config()
}

/// 3 rarities (70 / 20 / 10 %), guarantee from tier 1, soft pity from 41, hard pity at 50, guarantee every 8.
fn three_tiers() -> DrawConfig {
    DrawConfig { rates: vec![0.7, 0.2, 0.1], pity: PityConfig { soft_start: 40, soft_step: 0.1, hard: 50, rare_every: 8, rare_from: Some(1) } }
}

// --- legendary chance -------------------------------------------------------------------------------------------

/// Before soft pity (up to the 75th opening without a legendary), the chance stays at the base rate of 1 %.
#[test]
fn legendary_chance_equals_the_base_rate_before_soft_pity() {
    assert_eq!(legendary_chance(pity(0, 0), &default_cfg()), 0.01);
    assert_eq!(legendary_chance(pity(74, 0), &default_cfg()), 0.01);
}

/// Under soft pity, each opening adds `softStep` (6 %): 7 % at the 76th opening, 13 % at the 77th.
#[test]
fn legendary_chance_increases_by_soft_step_under_soft_pity() {
    assert!((legendary_chance(pity(75, 0), &default_cfg()) - 0.07).abs() < 1e-12);
    assert!((legendary_chance(pity(76, 0), &default_cfg()) - 0.13).abs() < 1e-12);
}

/// At the 90th opening without a legendary (89 behind), the legendary is certain.
#[test]
fn legendary_chance_equals_one_at_hard_pity() {
    assert_eq!(legendary_chance(pity(89, 0), &default_cfg()), 1.0);
}

// --- rarity roll ------------------------------------------------------------------------------------------------

/// Without pity, [0, 1) is cut as: legendary first (1 %), then common, uncommon, rare, epic in proportion to their
/// rates. `u` is placed on each side of the thresholds.
#[test]
fn roll_rarity_splits_the_unit_interval_by_base_rates() {
    let (c, p) = (default_cfg(), Pity::default());
    assert_eq!(roll_rarity(0.0, p, &c), LEGENDARY);
    assert_eq!(roll_rarity(0.0099, p, &c), LEGENDARY);
    assert_eq!(roll_rarity(0.011, p, &c), COMMON);
    assert_eq!(roll_rarity(0.5, p, &c), COMMON);
    assert_eq!(roll_rarity(0.7, p, &c), UNCOMMON);
    assert_eq!(roll_rarity(0.9, p, &c), RARE);
    assert_eq!(roll_rarity(0.99, p, &c), EPIC);
    assert_eq!(roll_rarity(0.9999999, p, &c), EPIC);
}

/// At hard pity, every `u` gives the legendary.
#[test]
fn roll_rarity_always_gives_a_legendary_at_hard_pity() {
    for u in [0.0, 0.5, 0.999999] {
        assert_eq!(roll_rarity(u, pity(89, 0), &default_cfg()), LEGENDARY);
    }
}

/// When the guarantee triggers (10th opening without Rare+), sweeping 2 000 values of `u` only ever gives Rare, Epic
/// or Legendary, and all three are reachable.
#[test]
fn roll_rarity_gives_rare_or_better_when_the_guarantee_triggers() {
    let c = default_cfg();
    let mut seen: Vec<usize> = (0..2000).map(|i| roll_rarity((i as f64 + 0.5) / 2000.0, pity(0, 9), &c)).collect();
    seen.sort();
    seen.dedup();
    assert_eq!(seen, vec![RARE, EPIC, LEGENDARY]);
}

// --- pity counters ----------------------------------------------------------------------------------------------

/// A legendary resets both counters; Rare or Epic resets only the guarantee counter; anything else increments both.
#[test]
fn next_pity_resets_the_counters_depending_on_the_rarity() {
    let c = default_cfg();
    assert_eq!(next_pity(pity(10, 5), COMMON, &c), pity(11, 6));
    assert_eq!(next_pity(pity(10, 5), RARE, &c), pity(11, 0));
    assert_eq!(next_pity(pity(10, 5), EPIC, &c), pity(11, 0));
    assert_eq!(next_pity(pity(10, 5), LEGENDARY, &c), pity(0, 0));
}

// --- long-run behaviour -----------------------------------------------------------------------------------------

/// Over long seeded runs, no gap between two legendaries exceeds 90, and no run without Rare+ reaches 10.
#[test]
fn simulation_respects_hard_pity_and_the_rare_guarantee() {
    let c = default_cfg();
    let sim = simulate(&c, 400_000, mulberry(1));
    assert!(i64::from(*sim.legendary_gaps.iter().max().unwrap()) <= c.pity.hard);

    let (mut run, mut max_run) = (0, 0);
    let mut p = Pity::default();
    let mut rng = mulberry(2);
    for _ in 0..100_000 {
        let r = roll_rarity(rng(), p, &c);
        run = if r >= RARE { 0 } else { run + 1 };
        max_run = max_run.max(run);
        p = next_pity(p, r, &c);
    }
    assert!(max_run < c.pity.rare_every);
}

/// The real rates, pity included, are those published on the case page: ~1.81 % legendary and ~5 % epic.
#[test]
fn simulation_gives_the_expected_rates_for_the_default_config() {
    let sim = simulate(&default_cfg(), 400_000, mulberry(1));
    let rate = |r: usize| sim.counts[r] as f64 / sim.draws as f64;
    assert!(rate(LEGENDARY) > 0.0170 && rate(LEGENDARY) < 0.0192);
    assert!(rate(EPIC) > 0.047 && rate(EPIC) < 0.052);
}

// --- photo pick (anti-duplicate) --------------------------------------------------------------------------------

/// Owning "a" and "c", every `u` gives "b": a missing photo always wins over a duplicate.
#[test]
fn pick_photo_favors_missing_photos() {
    let pool = ["a", "b", "c"];
    for u in [0.0, 0.5, 0.99] {
        assert_eq!(pick_photo(u, &pool, |p| *p == "a" || *p == "c"), Some(&"b"));
    }
}

/// Owning everything, the pick is uniform over the whole pool (in its stable order); an empty pool gives nothing.
#[test]
fn pick_photo_falls_back_to_the_whole_pool_when_everything_is_owned() {
    let pool = ["a", "b", "c"];
    assert_eq!(pick_photo(0.0, &pool, |_| true), Some(&"a"));
    assert_eq!(pick_photo(0.99, &pool, |_| true), Some(&"c"));
    assert_eq!(pick_photo(0.5, &[] as &[&str], |_| true), None);
}

// --- custom rarities --------------------------------------------------------------------------------------------

/// With creator-defined rarities, the top tier comes first, then the others in order of their rates.
#[test]
fn custom_three_tiers_draw_according_to_their_rates() {
    let c = three_tiers();
    assert!(c.validate().is_ok());
    assert_eq!(roll_rarity(0.0, Pity::default(), &c), 2);
    assert_eq!(roll_rarity(0.5, Pity::default(), &c), 0);
    assert_eq!(roll_rarity(0.95, Pity::default(), &c), 1);
}

/// Hard pity targets the top tier whatever their number; the guarantee gives a tier >= `rareFrom`.
#[test]
fn custom_tiers_guarantee_the_top_at_hard_pity_and_rare_from_every_rare_every() {
    let c = three_tiers();
    assert_eq!(roll_rarity(0.99, pity(49, 0), &c), 2);
    for u in [0.0, 0.4, 0.99] {
        assert!(roll_rarity(u, pity(0, 7), &c) >= 1);
    }
}

/// With both protections disabled (1 000 000), 2 tiers at 80 / 20 % come out at their stated rates.
#[test]
fn two_tiers_observed_rates_match_the_stated_rates() {
    let c = DrawConfig {
        rates: vec![0.8, 0.2],
        pity: PityConfig { soft_start: 40, soft_step: 0.1, hard: 1_000_000, rare_every: 1_000_000, rare_from: Some(1) },
    };
    let mut s: u64 = 7;
    let sim = simulate(&c, 100_000, move || {
        s = (s * 1664525 + 1013904223) % 4294967296;
        s as f64 / 4294967296.0
    });
    assert!((sim.counts[1] as f64 / sim.draws as f64 - 0.2).abs() < 0.05);
}
