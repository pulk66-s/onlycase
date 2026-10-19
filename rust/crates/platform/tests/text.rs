//! # Feature: strings behave like in JavaScript
//!
//! Length limits (`.max(500)`, `.slice(0, 300)`) count UTF-16 code units, `trim()` removes JavaScript's white space and
//! line terminators (not U+0085, U+180E or U+200B), and numbers are written like `String(n)`. Using Rust's own rules
//! would accept or cut different inputs than the Node service.
//!
//! ## What is tested
//! `js_trim`, `js_len`, `js_slice`, `note`, `is_js_whitespace`, `js_number_string` (src/text.rs).
//!
//! ## How
//! Golden vectors from `String.prototype.trim/length/slice` and `String(n)` on unicode and edge inputs. Slices that would
//! cut a surrogate pair in half are not compared (Rust strings cannot hold half a character: see the README).

mod common;

use common::golden;
use platform::text::{js_len, js_number_string, js_slice, js_trim, note};

/// trim, length and slice(0, n) give the TypeScript results on 13 inputs (accents, emoji, every kind of space).
#[test]
fn trim_length_and_slice_match_javascript() {
    for v in golden()["texts"].as_array().unwrap() {
        let s = v["s"].as_str().unwrap();
        assert_eq!(js_trim(s), v["trim"].as_str().unwrap(), "trim {s:?}");
        assert_eq!(js_len(s) as u64, v["length"].as_u64().unwrap(), "length {s:?}");
        for sl in v["slices"].as_array().unwrap() {
            assert_eq!(js_slice(s, sl["n"].as_u64().unwrap() as usize), sl["out"].as_str().unwrap(), "slice {s:?}");
        }
    }
}

/// A cut that would split an emoji keeps the whole emoji out.
#[test]
fn slice_never_splits_a_character() {
    assert_eq!(js_slice("a😀b", 2), "a");
    assert_eq!(js_slice("a😀b", 3), "a😀");
}

/// The optional-note normalisation: trimmed, cut, empty = none.
#[test]
fn note_trims_cuts_and_drops_empty_notes() {
    assert_eq!(note(Some("  hello  "), 300), Some("hello".into()));
    assert_eq!(note(Some("   "), 300), None);
    assert_eq!(note(None, 300), None);
    assert_eq!(note(Some("abcdef"), 3), Some("abc".into()));
}

/// `String(n)` on 19 numbers: integers, decimals, the exponent thresholds (1e21, 1e-7), NaN and infinities.
#[test]
fn numbers_are_written_like_javascript() {
    for v in golden()["numberStrings"].as_array().unwrap() {
        let n = match &v["n"] {
            serde_json::Value::String(s) => match s.as_str() {
                "NaN" => f64::NAN,
                "Infinity" => f64::INFINITY,
                _ => f64::NEG_INFINITY,
            },
            n => n.as_f64().unwrap(),
        };
        assert_eq!(js_number_string(n), v["s"].as_str().unwrap(), "{v}");
    }
    assert_eq!(js_number_string(-0.0), "0");
}
