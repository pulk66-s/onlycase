//! Demo data of the closed beta (port of `src/server/demo.ts`, `demo-creators.ts`, `demo-fans.ts`, `demo-media.ts`):
//! the Golden Hour demo collection, the absurd demo creators with their collections, pictures, drops and perks, the
//! demo media, and the demo fans ("bot_…") whose streaks a periodic sweep keeps alive.
//!
//! The specs (`DEMO_CREATORS`, `DEMO_PERKS`, `DEMO_FANS`, `DEMO_PHOTOS`) are the TypeScript ones, exported as JSON by
//! `rust/tools/demo-golden.ts` into `src/data.json` and embedded here.

pub mod data;
pub mod demo;
pub mod demo_creators;
pub mod demo_exif;
pub mod demo_fans;
pub mod demo_media;
pub mod http;

/// Shown before every demo creator's name, so nobody mistakes them for real people (`src/lib/demo.ts`).
pub use catalog::public_creators::BOT_PREFIX;
