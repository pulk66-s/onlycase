//! # Feature: timestamps exchanged with Prisma and the front end
//!
//! Prisma stores `timestamp(3)`: UTC, to the millisecond. Values written by the service must compare equal to what is
//! read back (series completion compares `completedAt` with `fulfilledAt`; verification compares opening times), and
//! dates sent to the front end must look like JavaScript's `Date.toJSON()` (`2026-10-18T12:34:56.789Z`).
//!
//! ## What is tested
//! `time::truncate_ms`, `time::now_ms` and `time::iso::format` (platform/src/time.rs).
//!
//! ## How
//! Pure functions on fixed timestamps; no database.

use chrono::{NaiveDateTime, Timelike};
use platform::time::{iso, now_ms, truncate_ms};

fn at(s: &str) -> NaiveDateTime {
    NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f").unwrap()
}

/// Microseconds are dropped (not rounded): 56.789123 s becomes 56.789 s, as `timestamp(3)` would store it.
#[test]
fn truncates_to_the_millisecond() {
    assert_eq!(truncate_ms(at("2026-10-18 12:34:56.789999")), at("2026-10-18 12:34:56.789"));
    assert_eq!(now_ms().nanosecond() % 1_000_000, 0);
}

/// Dates are formatted like a JavaScript `Date`: always three decimals and a trailing `Z`.
#[test]
fn formats_like_a_javascript_date() {
    assert_eq!(iso::format(&at("2026-10-18 12:34:56.789")), "2026-10-18T12:34:56.789Z");
    assert_eq!(iso::format(&at("2026-10-18 12:34:56.0")), "2026-10-18T12:34:56.000Z");
}

/// A frozen clock gives the same time until it is set or advanced, and follows the system again once released.
#[test]
fn the_clock_can_be_frozen_moved_and_released() {
    let clock = platform::Clock::fixed(at("2026-10-18 12:00:00.123456"));
    assert_eq!(iso::format(&clock.now()), "2026-10-18T12:00:00.123Z");
    clock.advance(chrono::Duration::days(1));
    assert_eq!(iso::format(&clock.now()), "2026-10-19T12:00:00.123Z");
    clock.set(at("2030-01-01 00:00:00.0"));
    assert_eq!(clock.now_millis(), 1_893_456_000_000);
    clock.release();
    assert!((clock.now() - now_ms()).num_seconds().abs() < 5);
    let system = platform::Clock::system();
    assert!((system.now() - now_ms()).num_seconds().abs() < 5);
}

/// Milliseconds since the epoch round-trip (`new Date(ms)`, `getTime()`).
#[test]
fn milliseconds_round_trip() {
    let t = platform::time::from_millis(1_760_789_696_789);
    assert_eq!(iso::format(&t), "2025-10-18T12:14:56.789Z");
    assert_eq!(platform::time::millis(&t), 1_760_789_696_789);
}

/// ISO dates parse like `new Date(…)` for the forms the API receives: a day (UTC midnight), a date-time with `Z` or an
/// offset, a date-time without offset (the services run in UTC); anything else is refused.
#[test]
fn iso_strings_parse_like_new_date() {
    let p = |s| iso::parse(s).map(|d| iso::format(&d));
    assert_eq!(p("2026-10-18").as_deref(), Some("2026-10-18T00:00:00.000Z"));
    assert_eq!(p("2026-10-18T12:30:00Z").as_deref(), Some("2026-10-18T12:30:00.000Z"));
    assert_eq!(p("2026-10-18T12:30:00.5+02:00").as_deref(), Some("2026-10-18T10:30:00.500Z"));
    assert_eq!(p("2026-10-18T12:30").as_deref(), Some("2026-10-18T12:30:00.000Z"));
    assert_eq!(p("nope"), None);
}
