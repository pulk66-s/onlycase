//! # Feature: small creator rules shared by the studio, the plans and the media routes
//!
//! Handles are 3 to 24 characters of a-z, 0-9 and _; price and plan problems are shown in the member's language; a
//! stored key ending in .mp4/.webm is a video; collection and drop slugs are readable ASCII plus a random suffix;
//! JavaScript rounding (`Math.round`) sends halves towards +∞.
//!
//! ## What is tested
//! `creator_rules::{is_valid_handle, price_error, plan_error}`, `media::media_kind_of`, `rarity::{slugify,
//! unique_slug, shard_config_from_tiers}`, `opening_fx::is_valid_emoji`, `util::{js_round, js_string}`.
//!
//! ## How
//! Pure functions on fixed inputs (the bulk of these rules is compared with TypeScript in `golden.rs`).

use catalog::creator_rules::{is_valid_handle, plan_error, price_error, PlanTerms};
use catalog::media::media_kind_of;
use catalog::opening_fx::is_valid_emoji;
use catalog::rarity::{shard_config_from_tiers, slugify, unique_slug};
use catalog::util::{js_round, js_string};
use platform::Locale;

/// `HANDLE_RE`.
#[test]
fn handles() {
    for ok in ["abc", "lea_x", "a1_", &"z".repeat(24)] {
        assert!(is_valid_handle(ok), "{ok}");
    }
    for bad in ["ab", "Abc", "a-b", "a b", &"z".repeat(25), "é_ab"] {
        assert!(!is_valid_handle(bad), "{bad}");
    }
}

/// Problems come back translated; English is the source text.
#[test]
fn price_and_plan_problems_are_translated() {
    assert_eq!(price_error(300.0, 2700.0, Locale::EN), None);
    let en = price_error(300.0, 3500.0, Locale::EN).unwrap();
    assert_eq!(en, "The bundle of 10 cannot cost more than 10 single openings.");
    let fr = price_error(300.0, 3500.0, Locale::FR).unwrap();
    assert_ne!(fr, en);
    let plan = PlanTerms { price_cents: 50.0, interval_days: 30.0, cases_per_interval: 4.0 };
    assert_eq!(plan_error(plan, Locale::EN).unwrap(), "The subscription price must be 0 € (free) or between 0.99 € and 199.99 €.");
    assert!(plan_error(PlanTerms { price_cents: 0.0, ..plan }, Locale::FR).is_none()); // free plan
}

/// Videos are the .mp4 and .webm keys; everything else is an image.
#[test]
fn media_kinds() {
    assert_eq!(media_kind_of("photos/x.mp4"), "video");
    assert_eq!(media_kind_of("photos/x.webm"), "video");
    assert_eq!(media_kind_of("photos/x.webp"), "image");
    assert_eq!(media_kind_of("demo/golden-hour/1.jpg"), "image");
    assert_eq!(media_kind_of("photos/x.MP4"), "image"); // case-sensitive, as the regex
}

/// Slugs: accents removed, lowercase, runs of other characters as "-", 40 characters, "serie" when nothing is left;
/// a unique slug adds 6 random hex characters.
#[test]
fn slugs() {
    assert_eq!(slugify("  Été à Paris !! "), "ete-a-paris");
    assert_eq!(slugify("日本"), "serie");
    assert_eq!(slugify(&"ab ".repeat(30)).len(), 40);
    let (a, b) = (unique_slug("Golden hour"), unique_slug("Golden hour"));
    assert!(a.starts_with("golden-hour-") && a.len() == 18 && a != b);
    let tiers = draw_engine::rarity::default_tiers();
    assert_eq!(shard_config_from_tiers(&tiers).per_duplicate, vec![1, 3, 10, 30, 100]);
}

/// Emoji code points only (16 UTF-16 units at most: nine 🔥 are too many); nothing readable.
#[test]
fn emoji_particles() {
    for ok in ["🔥", "👩🏽‍🚀", "❤️", "🇫🇷"] {
        assert!(is_valid_emoji(ok), "{ok}");
    }
    for bad in ["", "a", "buy now", "🔥🔥🔥🔥🔥🔥🔥🔥🔥"] {
        assert!(!is_valid_emoji(bad), "{bad}");
    }
}

/// `Math.round` and `String(number)`.
#[test]
fn javascript_numbers() {
    assert_eq!((js_round(2.5), js_round(-2.5), js_round(-2.6), js_round(0.49999999999999994)), (3.0, -2.0, -3.0, 0.0));
    assert_eq!((js_string(60.0), js_string(0.1), js_string(-3.0)), ("60".to_string(), "0.1".to_string(), "-3".to_string()));
}
