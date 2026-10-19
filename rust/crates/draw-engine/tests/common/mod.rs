//! Helpers shared by the draw-engine test files. No logic under test lives here.
#![allow(dead_code)]

use draw_engine::Pity;

/// Pity counters, written `pity(since_legendary, since_rare)` to keep the tables of cases short.
pub fn pity(since_legendary: i32, since_rare: i32) -> Pity {
    Pity { since_legendary, since_rare }
}

/// `mulberry32`, the seeded generator of the TypeScript tests, reproduced bit for bit (`Math.imul` = wrapping u32
/// multiplication, `>>>` = logical shift). Same seed, same sequence as in TypeScript: simulations are comparable.
pub fn mulberry(mut seed: u32) -> impl FnMut() -> f64 {
    move || {
        seed = seed.wrapping_add(0x6d2b79f5);
        let mut t = (seed ^ (seed >> 15)).wrapping_mul(1 | seed);
        t = (t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t))) ^ t;
        f64::from(t ^ (t >> 14)) / 4294967296.0
    }
}
