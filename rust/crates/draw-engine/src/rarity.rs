//! Rarities of a collection: defined by the creator (name, color, shards), ordered from most common to rarest.
//! The position in the list is the index used by the draw engine; `key` is what is stored on photos and openings.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::ConfigError;

pub const MIN_TIERS: usize = 2;
pub const MAX_TIERS: usize = 7;

/// (key, label, color, shards) of the default 5-rarity configuration.
pub const DEFAULT_TIERS: [(&str, &str, &str, i32); 5] = [
    ("COMMON", "Common", "#9aa5b1", 1),
    ("UNCOMMON", "Uncommon", "#22c55e", 3),
    ("RARE", "Rare", "#3b82f6", 10),
    ("EPIC", "Epic", "#a855f7", 30),
    ("LEGENDARY", "Legendary", "#f5b301", 100),
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Tier {
    pub key: String,
    pub label: String,
    pub color: String,
    /// Shards earned per duplicate; spent to craft free case openings.
    pub shards: i32,
}

pub fn default_tiers() -> Vec<Tier> {
    DEFAULT_TIERS
        .iter()
        .map(|(key, label, color, shards)| Tier { key: key.to_string(), label: label.to_string(), color: color.to_string(), shards: *shards })
        .collect()
}

fn invalid(message: impl Into<String>) -> ConfigError {
    ConfigError { path: "rarities", message: message.into() }
}

/// Parses and validates the `Series.rarities` JSON column (`parseTiers`). Labels come out trimmed, like zod's `.trim()`.
pub fn parse_tiers(raw: &Value) -> Result<Vec<Tier>, ConfigError> {
    let mut tiers: Vec<Tier> = serde_json::from_value(raw.clone()).map_err(|e| invalid(e.to_string()))?;
    if !(MIN_TIERS..=MAX_TIERS).contains(&tiers.len()) {
        return Err(invalid(format!("between {MIN_TIERS} and {MAX_TIERS} rarities expected")));
    }
    for t in &mut tiers {
        t.label = t.label.trim().to_string();
        let key_ok = (1..=24).contains(&t.key.len()) && t.key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        // zod counts UTF-16 code units; identical for every label made of BMP characters.
        let label_len = t.label.encode_utf16().count();
        let color_ok = t.color.len() == 7 && t.color.starts_with('#') && t.color[1..].chars().all(|c| c.is_ascii_hexdigit());
        if !key_ok || !(1..=24).contains(&label_len) || !color_ok || !(1..=10_000).contains(&t.shards) {
            return Err(invalid(format!("invalid rarity {:?}", t.key)));
        }
    }
    let mut keys: Vec<&str> = tiers.iter().map(|t| t.key.as_str()).collect();
    let mut labels: Vec<String> = tiers.iter().map(|t| t.label.to_lowercase()).collect();
    keys.sort();
    keys.dedup();
    labels.sort();
    labels.dedup();
    if keys.len() != tiers.len() || labels.len() != tiers.len() {
        return Err(invalid("Two rarities cannot have the same name."));
    }
    Ok(tiers)
}

/// Effects level (0 = subtle ... 4 = legendary) of a rarity: the highest always triggers the maximum effects.
pub fn fx_level(index: usize, count: usize) -> u8 {
    if count <= 1 {
        return 0;
    }
    // Math.round rounds halves up; every value here is positive, so f64::round (halves away from zero) matches.
    ((index * 4) as f64 / (count - 1) as f64).round() as u8
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TierInfo {
    pub key: String,
    pub label: String,
    pub color: String,
    pub level: u8,
    pub index: usize,
}

/// Display info of a rarity from its key (falls back to the most common if the key is unknown).
pub fn tier_info(tiers: &[Tier], key: &str) -> TierInfo {
    let i = tiers.iter().position(|t| t.key == key).unwrap_or(0);
    let t = &tiers[i];
    TierInfo { key: t.key.clone(), label: t.label.clone(), color: t.color.clone(), level: fx_level(i, tiers.len()), index: i }
}
