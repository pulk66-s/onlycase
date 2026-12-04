//! Pure draw engine (no I/O): the Rust port of `src/lib/draw/*` and `src/lib/rarity.ts`.
//!
//! Every function must give bit-for-bit the same result as its TypeScript twin, otherwise draws already dealt by the
//! Node service could no longer be verified. `tests/golden.rs` checks this against vectors produced by the TypeScript code
//! (`tools/gen-golden.ts`).

pub mod config;
pub mod emoji_table;
pub mod engine;
pub mod js;
pub mod opening_fx;
pub mod fairness;
pub mod foil;
pub mod rarity;

pub use config::{case_craft_cost, ConfigError, DrawConfig, PityConfig, ShardConfig};
pub use foil::{credited_left, is_foil, paid_spares, spare_foils, spare_regular, FOIL_CHANCE};
pub use engine::{legendary_chance, next_pity, pick_photo, roll_rarity, simulate, Pity, Simulation};
pub use rarity::{tier_info, Tier, TierInfo};
