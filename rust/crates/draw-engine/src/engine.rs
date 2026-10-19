use serde::{Deserialize, Serialize};

use crate::config::DrawConfig;

/// Pity counters of a user for a case.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pity {
    /// Openings since the last legendary.
    pub since_legendary: i32,
    /// Openings since the last Rare or better.
    pub since_rare: i32,
}

/// Legendary probability for the next opening.
pub fn legendary_chance(pity: Pity, cfg: &DrawConfig) -> f64 {
    let n = i64::from(pity.since_legendary) + 1;
    if n >= cfg.pity.hard {
        return 1.0;
    }
    let mut p = cfg.rates[cfg.top()];
    if n > cfg.pity.soft_start {
        p += cfg.pity.soft_step * (n - cfg.pity.soft_start) as f64;
    }
    p.min(1.0)
}

/// Draws a rarity from a uniform number u in [0, 1).
///
/// 1. Legendary with the probability given by the pity.
/// 2. Otherwise, if the Rare+ guarantee triggers: a rarity from `rare_from` to top-1, in proportion to their rates.
/// 3. Otherwise, draw among the other rarities in proportion to their base rates.
pub fn roll_rarity(u: f64, pity: Pity, cfg: &DrawConfig) -> usize {
    let top = cfg.top();
    let p_top = legendary_chance(pity, cfg);
    if u < p_top {
        return top;
    }

    // Rescales u into [0, 1) for the part outside the highest rarity.
    let w = (u - p_top) / (1.0 - p_top);

    if i64::from(pity.since_rare) + 1 >= cfg.pity.rare_every {
        // Guarantee: among the rarities from rareFrom to top-1, highest to lowest, in proportion to their rates.
        let from = cfg.rare_from();
        let mut mass = 0.0;
        for r in from..top {
            mass += cfg.rates[r];
        }
        let mut acc = 0.0;
        for r in (from..top).rev() {
            acc += cfg.rates[r] / mass;
            if w < acc {
                return r;
            }
        }
        return from; // floating-point rounding
    }

    let v = w * (1.0 - cfg.rates[top]);
    let mut acc = 0.0;
    for r in 0..top {
        acc += cfg.rates[r];
        if v < acc {
            return r;
        }
    }
    top - 1 // floating-point rounding
}

pub fn next_pity(pity: Pity, rarity: usize, cfg: &DrawConfig) -> Pity {
    Pity {
        since_legendary: if rarity == cfg.top() { 0 } else { pity.since_legendary + 1 },
        since_rare: if rarity >= cfg.rare_from() { 0 } else { pity.since_rare + 1 },
    }
}

/// Picks a photo within the drawn rarity, favoring those the user does not own yet (anti-duplicate).
/// `pool` must be sorted stably (by number) so the draw is replayable. `None` for an empty pool.
pub fn pick_photo<T>(u: f64, pool: &[T], is_owned: impl Fn(&T) -> bool) -> Option<&T> {
    if pool.is_empty() {
        return None;
    }
    let fresh: Vec<&T> = pool.iter().filter(|p| !is_owned(p)).collect();
    let candidates: Vec<&T> = if fresh.is_empty() { pool.iter().collect() } else { fresh };
    let i = ((u * candidates.len() as f64).floor() as usize).min(candidates.len() - 1);
    Some(candidates[i])
}

#[derive(Debug, Clone, PartialEq)]
pub struct Simulation {
    pub draws: usize,
    pub counts: Vec<usize>,
    /// Openings needed per legendary obtained.
    pub legendary_gaps: Vec<i32>,
}

/// Simulates `draws` openings by a single player (to compute real rates with pity).
pub fn simulate(cfg: &DrawConfig, draws: usize, mut rng: impl FnMut() -> f64) -> Simulation {
    let mut counts = vec![0; cfg.rates.len()];
    let mut legendary_gaps = Vec::new();
    let mut pity = Pity::default();
    for _ in 0..draws {
        let r = roll_rarity(rng(), pity, cfg);
        counts[r] += 1;
        if r == cfg.top() {
            legendary_gaps.push(pity.since_legendary + 1);
        }
        pity = next_pity(pity, r, cfg);
    }
    Simulation { draws, counts, legendary_gaps }
}
