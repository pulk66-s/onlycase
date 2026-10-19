//! # Feature: a collection's rarities, defined by its creator
//!
//! A collection has 2 to 7 rarities, from the most common to the rarest, each with a key (stored on photos and
//! openings), a label, a color and its shard value. The position in the list is the index the draw engine works with.
//! The rarest always plays the strongest opening effects (level 4), the most common the subtlest (level 0).
//!
//! ## What is tested
//! `parse_tiers`, `tier_info` and `fx_level` (src/rarity.rs): the rules of the zod `tiersSchema` of `src/lib/rarity.ts`.
//!
//! ## How
//! JSON columns built with `serde_json::json!`, one broken rule at a time. The effects levels of every
//! (index, count) pair are compared with TypeScript in `golden.rs`.

use draw_engine::rarity::{default_tiers, fx_level, parse_tiers, tier_info};
use serde_json::json;

fn tier(key: &str, label: &str, color: &str, shards: i32) -> serde_json::Value {
    json!({ "key": key, "label": label, "color": color, "shards": shards })
}

/// The 5 default rarities (COMMON … LEGENDARY) round-trip through the JSON column.
#[test]
fn parses_the_default_tiers() {
    let raw = serde_json::to_value(default_tiers()).unwrap();
    assert_eq!(parse_tiers(&raw).unwrap(), default_tiers());
}

/// Two rarities cannot share a key, nor a label (case-insensitive): members could not tell them apart.
#[test]
fn rejects_duplicate_names_case_insensitively() {
    assert!(parse_tiers(&json!([tier("A", "Gold", "#000000", 1), tier("B", "gold", "#000000", 2)])).is_err());
    assert!(parse_tiers(&json!([tier("A", "Gold", "#000000", 1), tier("A", "Silver", "#000000", 2)])).is_err());
}

/// At least 2 rarities; keys in A-Z a-z 0-9 _; colors `#rrggbb`; shards from 1 to 10 000.
#[test]
fn rejects_bad_counts_keys_colors_and_shards() {
    let ok = tier("C", "C", "#000000", 1);
    assert!(parse_tiers(&json!([tier("A", "A", "#000000", 1)])).is_err());
    assert!(parse_tiers(&json!([tier("A B", "A", "#000000", 1), ok])).is_err());
    assert!(parse_tiers(&json!([tier("A", "A", "red", 1), ok])).is_err());
    assert!(parse_tiers(&json!([tier("A", "A", "#000000", 0), ok])).is_err());
}

/// Labels are stored trimmed (zod's `.trim()`), and an empty label is refused.
#[test]
fn trims_labels_and_refuses_empty_ones() {
    let ok = tier("B", "Rare", "#000000", 2);
    assert_eq!(parse_tiers(&json!([tier("A", "  Common ", "#000000", 1), ok])).unwrap()[0].label, "Common");
    assert!(parse_tiers(&json!([tier("A", "   ", "#000000", 1), ok])).is_err());
}

/// The rarest gets level 4, the others are spread between 0 and 4; an unknown key falls back to the most common.
#[test]
fn tier_info_gives_the_effects_level_and_falls_back_to_the_most_common() {
    let tiers = default_tiers();
    assert_eq!(tier_info(&tiers, "LEGENDARY").level, 4);
    assert_eq!(tier_info(&tiers, "RARE").level, 2);
    let unknown = tier_info(&tiers, "NOPE");
    assert_eq!((unknown.key.as_str(), unknown.index, unknown.level), ("COMMON", 0, 0));
    assert_eq!(fx_level(1, 3), 2);
    assert_eq!(fx_level(1, 4), 1);
}
