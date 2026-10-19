use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::rarity::{DEFAULT_TIERS, MAX_TIERS, MIN_TIERS};

/// Rarity indexes of the legacy 5-rarity configuration (tests and demo collection).
pub const COMMON: usize = 0;
pub const UNCOMMON: usize = 1;
pub const RARE: usize = 2;
pub const EPIC: usize = 3;
pub const LEGENDARY: usize = 4;

/// Value of `pity.hard` / `pity.rareEvery` that disables the matching guarantee.
pub const PITY_DISABLED: i64 = 1_000_000;
/// Default minimum guaranteed tier (index 2 = "Rare" in the legacy 5-rarity configuration).
pub const DEFAULT_RARE_FROM: usize = 2;
/// A crafted case costs this many "average duplicates" worth of shards.
pub const CASE_CRAFT_FACTOR: f64 = 10.0;

#[derive(Debug, thiserror::Error, PartialEq)]
#[error("invalid {path}: {message}")]
pub struct ConfigError {
    pub path: &'static str,
    pub message: String,
}

fn err(path: &'static str, message: impl Into<String>) -> ConfigError {
    ConfigError { path, message: message.into() }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PityConfig {
    /// Soft pity starts after this many openings without the highest rarity.
    pub soft_start: i64,
    /// Probability added to the highest rarity on each opening under soft pity.
    pub soft_step: f64,
    /// Highest rarity guaranteed at this opening.
    pub hard: i64,
    /// Rare or better guaranteed every N openings.
    pub rare_every: i64,
    /// Index of the first rarity covered by the guarantee (2 by default).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rare_from: Option<usize>,
}

/// Probabilities and pity of a case (`Case.drawConfig` column). Rates follow the order of the collection's rarities
/// (from most common to rarest). The "legendary" pity targets the highest rarity; the "rare or better" guarantee
/// applies to the rarities from `rare_from` up to the one just below the highest.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DrawConfig {
    /// Base probabilities per rarity, sum = 1.
    pub rates: Vec<f64>,
    pub pity: PityConfig,
}

impl DrawConfig {
    pub fn rare_from(&self) -> usize {
        self.pity.rare_from.unwrap_or(DEFAULT_RARE_FROM)
    }

    pub fn top(&self) -> usize {
        self.rates.len() - 1
    }

    /// Same rules as the zod `drawConfigSchema`.
    pub fn validate(&self) -> Result<(), ConfigError> {
        let n = self.rates.len();
        if !(MIN_TIERS..=MAX_TIERS).contains(&n) {
            return Err(err("rates", format!("between {MIN_TIERS} and {MAX_TIERS} rates expected")));
        }
        if self.rates.iter().any(|r| !(0.0..=1.0).contains(r)) {
            return Err(err("rates", "each rate must be between 0 and 1"));
        }
        let p = &self.pity;
        if p.soft_start < 1 {
            return Err(err("pity.softStart", "must be at least 1"));
        }
        if !(p.soft_step > 0.0 && p.soft_step <= 1.0) {
            return Err(err("pity.softStep", "must be in (0, 1]"));
        }
        if p.hard < 2 {
            return Err(err("pity.hard", "must be at least 2"));
        }
        if p.rare_every < 1 {
            return Err(err("pity.rareEvery", "must be at least 1"));
        }
        if p.rare_from == Some(0) {
            return Err(err("pity.rareFrom", "must be at least 1"));
        }
        let sum: f64 = self.rates.iter().sum();
        if (sum - 1.0).abs() >= 1e-9 {
            return Err(err("rates", "rates must sum to 1"));
        }
        if p.hard <= p.soft_start {
            return Err(err("pity.hard", "pity.hard must be greater than pity.softStart"));
        }
        if p.rare_every < PITY_DISABLED && guarantee_mass(&self.rates, self.rare_from()) <= 0.0 {
            return Err(err(
                "pity.rareEvery",
                "the rare+ guarantee needs at least one rarity with a rate between rareFrom and the top rarity",
            ));
        }
        Ok(())
    }

    /// Parses and validates a JSON column (`parseDrawConfig`).
    pub fn parse(raw: &Value) -> Result<Self, ConfigError> {
        let cfg: Self = serde_json::from_value(raw.clone()).map_err(|e| err("drawConfig", e.to_string()))?;
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn default_config() -> Self {
        Self {
            rates: vec![0.6, 0.25, 0.1, 0.04, 0.01],
            pity: PityConfig { soft_start: 75, soft_step: 0.06, hard: 90, rare_every: 10, rare_from: None },
        }
    }
}

/// Sum of the rates of the rarities covered by the "rare or better" guarantee (from rareFrom up to the one just below the highest).
pub fn guarantee_mass(rates: &[f64], rare_from: usize) -> f64 {
    let end = rates.len().saturating_sub(1);
    if rare_from >= end {
        return 0.0;
    }
    rates[rare_from..end].iter().fold(0.0, |a, b| a + b)
}

/// Shard economy of a collection (`Series.shardConfig` column), indexed like the rarities.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShardConfig {
    /// Shards earned per duplicate, per rarity.
    pub per_duplicate: Vec<i32>,
}

impl ShardConfig {
    pub fn validate(&self) -> Result<(), ConfigError> {
        let n = self.per_duplicate.len();
        if !(MIN_TIERS..=MAX_TIERS).contains(&n) {
            return Err(err("perDuplicate", format!("between {MIN_TIERS} and {MAX_TIERS} values expected")));
        }
        if self.per_duplicate.iter().any(|s| *s < 0) {
            return Err(err("perDuplicate", "must not be negative"));
        }
        Ok(())
    }

    pub fn parse(raw: &Value) -> Result<Self, ConfigError> {
        let cfg: Self = serde_json::from_value(raw.clone()).map_err(|e| err("shardConfig", e.to_string()))?;
        cfg.validate()?;
        Ok(cfg)
    }

    /// Shards a duplicate of this rarity gives (0 for an unknown rarity, like `perDuplicate[i] ?? 0`).
    pub fn shards(&self, rarity: usize) -> i32 {
        self.per_duplicate.get(rarity).copied().unwrap_or(0)
    }

    pub fn default_config() -> Self {
        Self { per_duplicate: DEFAULT_TIERS.iter().map(|t| t.3).collect() }
    }
}

/// Shard cost of crafting (= opening for free) one case: the average shards a duplicate draw yields, times
/// `CASE_CRAFT_FACTOR`. A generous case therefore costs more than a stingy one, and a creator who inflates shard values
/// cannot make crafting trivially cheap.
pub fn case_craft_cost(draw: &DrawConfig, shards: &ShardConfig) -> i32 {
    let expected = draw
        .rates
        .iter()
        .enumerate()
        .fold(0.0, |sum, (i, rate)| sum + rate * f64::from(shards.shards(i)));
    let cost = (expected * CASE_CRAFT_FACTOR - 1e-9).ceil();
    (cost as i32).max(1)
}
