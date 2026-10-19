//! The parts of `src/lib/rarity.ts` the draw engine does not need: default rates, keys from names, shard economy.

use draw_engine::rarity::Tier;
use draw_engine::ShardConfig;
use unicode_normalization::UnicodeNormalization;

use crate::util::js_round;

pub use draw_engine::rarity::{MAX_TIERS, MIN_TIERS};

pub const SHARD_LADDER: [i32; 7] = [1, 3, 10, 30, 100, 300, 1000];
pub const TIER_PALETTE: [&str; 7] = ["#9aa5b1", "#22c55e", "#3b82f6", "#a855f7", "#f5b301", "#ef4444", "#14b8a6"];

/// `shardConfigFromTiers`.
pub fn shard_config_from_tiers(tiers: &[Tier]) -> ShardConfig {
    ShardConfig { per_duplicate: tiers.iter().map(|t| t.shards).collect() }
}

/// `defaultRates(n)`: each tier ~2.5x less frequent than the previous one, rounded to 0.1%.
pub fn default_rates(n: usize) -> Vec<f64> {
    let w: Vec<f64> = (0..n).map(|i| 0.4f64.powf(i as f64)).collect();
    let total = w.iter().fold(0.0, |a, b| a + b);
    let mut pct: Vec<f64> = w.iter().map(|x| js_round((x / total) * 1000.0) / 10.0).collect();
    let rest = pct[1..].iter().fold(0.0, |a, b| a + b);
    pct[0] = js_round((100.0 - rest) * 10.0) / 10.0;
    pct.into_iter().map(|p| p / 100.0).collect()
}

/// NFD, then combining marks U+0300–U+036F removed (`normalize("NFD").replace(/[̀-ͯ]/g, "")`).
pub fn strip_accents(s: &str) -> String {
    s.nfd().filter(|c| !('\u{0300}'..='\u{036f}').contains(c)).collect()
}

/// Runs of characters outside `keep` replaced by `sep`, then `sep` trimmed at both ends.
fn collapse(s: &str, keep: impl Fn(char) -> bool, sep: char) -> String {
    let mut out = String::new();
    let mut in_run = false;
    for c in s.chars() {
        if keep(c) {
            out.push(c);
            in_run = false;
        } else if !in_run {
            out.push(sep);
            in_run = true;
        }
    }
    out.trim_matches(sep).to_string()
}

/// `tierKey(label, taken)`: a stable key from a name ("Super rare" → SUPER_RARE), unique among `taken`.
pub fn tier_key(label: &str, taken: &[String]) -> String {
    let upper = strip_accents(label).to_uppercase();
    let mut base = collapse(&upper, |c| c.is_ascii_uppercase() || c.is_ascii_digit(), '_');
    base.truncate(20);
    if base.is_empty() {
        base = "RARITY".into();
    }
    let mut key = base.clone();
    let mut i = 2;
    while taken.contains(&key) {
        key = format!("{base}_{i}");
        i += 1;
    }
    key
}

/// `slugify` of `src/server/creator.ts`: lowercase ASCII words joined by "-", 40 characters at most, "serie" if empty.
pub fn slugify(s: &str) -> String {
    let lower = strip_accents(s).to_lowercase();
    let mut slug = collapse(&lower, |c| c.is_ascii_lowercase() || c.is_ascii_digit(), '-');
    slug.truncate(40);
    if slug.is_empty() {
        "serie".into()
    } else {
        slug
    }
}

/// `uniqueSlug`: the slug plus 3 random bytes in hexadecimal.
pub fn unique_slug(base: &str) -> String {
    format!("{}-{}", slugify(base), hex::encode(rand::random::<[u8; 3]>()))
}
