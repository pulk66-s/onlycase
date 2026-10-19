//! # Feature: a case's odds and a collection's shard economy, as configured by the creator
//!
//! A case stores its odds in `Case.drawConfig` (rates + pity) and a collection its shard values in
//! `Series.shardConfig`. Both are JSON written by the creator studio, so they are validated on every read: a bad
//! configuration must never reach a draw. Crafting a case (opening it for free with shards) costs ten times the average
//! shards a duplicate of that case yields, so a creator cannot make crafting trivially cheap.
//!
//! ## What is tested
//! `DrawConfig::validate` / `parse`, `ShardConfig`, `case_craft_cost` (src/config.rs): the same rules as the zod
//! schema `drawConfigSchema` of `src/lib/draw/config.ts`.
//!
//! ## How
//! Each rule is broken one at a time on the default configuration; JSON columns are parsed from `serde_json::json!`
//! literals. The cross-check against zod itself on a dozen configurations is in `golden.rs`.

use draw_engine::config::{guarantee_mass, PityConfig, PITY_DISABLED};
use draw_engine::{case_craft_cost, ConfigError, DrawConfig, ShardConfig};
use serde_json::json;

fn with(patch: impl FnOnce(&mut DrawConfig)) -> Result<(), ConfigError> {
    let mut c = DrawConfig::default_config();
    patch(&mut c);
    c.validate()
}

/// The default configuration (60 / 25 / 10 / 4 / 1 %, pity 75 / 6 % / 90, Rare+ every 10) is valid.
#[test]
fn accepts_the_default_config() {
    assert!(DrawConfig::default_config().validate().is_ok());
}

/// Rates are probabilities: they must add up to 1 (within 1e-9) and each be within [0, 1].
#[test]
fn rejects_rates_whose_sum_is_not_one_or_out_of_range() {
    assert!(with(|c| c.rates = vec![0.6, 0.25, 0.1, 0.04, 0.02]).is_err());
    assert!(with(|c| c.rates = vec![0.6, 0.25, 0.1, -0.04, 0.09]).is_err());
}

/// 2 to 7 rarities, like the creator studio allows.
#[test]
fn rejects_fewer_than_two_or_more_than_seven_rates() {
    assert!(with(|c| c.rates = vec![1.0]).is_err());
    assert!(with(|c| c.rates = vec![0.125; 8]).is_err());
}

/// Hard pity must come after the start of soft pity, otherwise soft pity never applies.
#[test]
fn rejects_hard_not_above_soft_start() {
    assert!(with(|c| c.pity.hard = 75).is_err());
}

/// softStep in (0, 1], softStart >= 1, rareFrom >= 1.
#[test]
fn rejects_out_of_range_pity_parameters() {
    assert!(with(|c| c.pity.soft_step = 0.0).is_err());
    assert!(with(|c| c.pity.soft_start = 0).is_err());
    assert!(with(|c| c.pity.rare_from = Some(0)).is_err());
}

/// A "rare or better" guarantee needs at least one rarity between `rareFrom` and the top (excluded) with a non-zero
/// rate, unless the guarantee is disabled (`rareEvery = 1 000 000`).
#[test]
fn rejects_a_guarantee_with_no_covered_tier_but_accepts_it_disabled() {
    let two = || DrawConfig { rates: vec![0.9, 0.1], pity: PityConfig { soft_start: 40, soft_step: 0.1, hard: 50, rare_every: 5, rare_from: Some(1) } };
    assert_eq!(guarantee_mass(&two().rates, 1), 0.0);
    assert!(two().validate().is_err());
    let mut disabled = two();
    disabled.pity.rare_every = PITY_DISABLED;
    assert!(disabled.validate().is_ok());
}

/// The JSON column is read with camelCase keys, `rareFrom` optional, unknown keys ignored; a wrong shape or a
/// non-integer count is refused.
#[test]
fn parses_the_json_column() {
    let raw = json!({ "rates": [0.6, 0.25, 0.1, 0.04, 0.01], "pity": { "softStart": 75, "softStep": 0.06, "hard": 90, "rareEvery": 10 }, "extra": 1 });
    assert_eq!(DrawConfig::parse(&raw).unwrap(), DrawConfig::default_config());
    assert!(DrawConfig::parse(&json!({ "rates": [1.0] })).is_err());
    assert!(DrawConfig::parse(&json!({ "rates": [0.5, 0.5], "pity": { "softStart": 1.5, "softStep": 0.1, "hard": 5, "rareEvery": 1000000 } })).is_err());
}

/// Shard values: 2 to 7 entries, none negative; an unknown rarity is worth 0.
#[test]
fn validates_shard_configs() {
    assert!(ShardConfig::parse(&json!({ "perDuplicate": [1, 3, 10, 30, 100] })).is_ok());
    assert!(ShardConfig::parse(&json!({ "perDuplicate": [1] })).is_err());
    assert!(ShardConfig::parse(&json!({ "perDuplicate": [1, -3] })).is_err());
    assert_eq!(ShardConfig::default_config().shards(9), 0);
}

/// Default case: 10 × (0.6×1 + 0.25×3 + 0.1×10 + 0.04×30 + 0.01×100) = 45.5, rounded up to 46. Never below 1, even when
/// duplicates give nothing.
#[test]
fn craft_costs_ten_average_duplicates_rounded_up() {
    assert_eq!(case_craft_cost(&DrawConfig::default_config(), &ShardConfig::default_config()), 46);
    let free = ShardConfig { per_duplicate: vec![0, 0, 0, 0, 0] };
    assert_eq!(case_craft_cost(&DrawConfig::default_config(), &free), 1);
}
