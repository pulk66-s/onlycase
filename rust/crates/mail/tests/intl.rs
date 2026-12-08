//! # Feature: dates and amounts formatted like `Intl` in the emails
//!
//! Receipts, spending alerts, self-exclusion and access-request emails print dates ("October 18, 2026 at 2:05 PM",
//! "18 octobre 2026 à 14:05") and amounts ("€2.99", "2,99 €") with `Intl` in the server's time zone (the request
//! notification always in Paris time). The Rust formats must be the same characters, including the no-break spaces of
//! French.
//!
//! ## What is tested
//! `intl::{date_long, date_time_long_short, money, hundredths, local_tz, Style::of}` (src/intl.rs).
//!
//! ## How
//! Expected strings taken from Node 22 (`new Intl.DateTimeFormat(…).format(…)`), in English, French and Spanish (not
//! offered yet: its formats are data ready for it), on dates chosen around midnight and daylight-saving changes, and on
//! amounts needing digit grouping.

use chrono::NaiveDate;
use chrono_tz::Tz;
use mail::intl::{date_long, date_time_long_short, hundredths, local_tz, money, Style};
use platform::Settings;

fn at(y: i32, m: u32, d: u32, h: u32, min: u32) -> chrono::NaiveDateTime {
    NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, min, 0).unwrap()
}
const PARIS: Tz = chrono_tz::Europe::Paris;

/// `dateStyle: "long"`: "October 18, 2026" (en), "18 October 2026" (en-GB), "18 octobre 2026" (fr).
#[test]
fn long_dates_per_locale() {
    let t = at(2026, 10, 18, 12, 5);
    assert_eq!(date_long(Style::EN_US, &t, Tz::UTC), "October 18, 2026");
    assert_eq!(date_long(Style::EN_GB, &t, Tz::UTC), "18 October 2026");
    assert_eq!(date_long(Style::FR, &t, Tz::UTC), "18 octobre 2026");
    assert_eq!(date_long(Style::FR, &at(2026, 2, 1, 0, 0), Tz::UTC), "1 février 2026");
}

/// With the time: "October 18, 2026 at 2:05 PM", "18 October 2026 at 14:05", "18 octobre 2026 à 14:05" (Paris time).
#[test]
fn long_dates_with_short_times() {
    let t = at(2026, 10, 18, 12, 5);
    assert_eq!(date_time_long_short(Style::EN_US, &t, PARIS), "October 18, 2026 at 2:05 PM");
    assert_eq!(date_time_long_short(Style::EN_GB, &t, PARIS), "18 October 2026 at 14:05");
    assert_eq!(date_time_long_short(Style::FR, &t, PARIS), "18 octobre 2026 à 14:05");
}

/// Midnight is 12 AM, noon 12 PM in English; the local day can differ from the UTC day.
#[test]
fn twelve_hour_clock_and_day_change() {
    assert_eq!(date_time_long_short(Style::EN_US, &at(2025, 12, 31, 23, 0), PARIS), "January 1, 2026 at 12:00 AM");
    assert_eq!(date_time_long_short(Style::EN_US, &at(2026, 1, 1, 11, 30), PARIS), "January 1, 2026 at 12:30 PM");
    assert_eq!(date_long(Style::FR, &at(2026, 12, 31, 23, 30), PARIS), "1 janvier 2027");
}

/// Summer time: Paris is UTC+2 in July, UTC+1 in January.
#[test]
fn daylight_saving_time_is_applied() {
    assert_eq!(date_time_long_short(Style::FR, &at(2026, 7, 14, 21, 59), PARIS), "14 juillet 2026 à 23:59");
    assert_eq!(date_time_long_short(Style::FR, &at(2026, 1, 14, 21, 59), PARIS), "14 janvier 2026 à 22:59");
}

/// Euros: "€1,234,567.89" in English, "1 234 567,89 €" in French (narrow no-break spaces between groups, a no-break
/// space before the symbol); negative amounts; other currencies written with their code.
#[test]
fn money_formats() {
    assert_eq!(money(Style::EN_US, 299, "EUR"), "€2.99");
    assert_eq!(money(Style::EN_US, 123456789, "EUR"), "€1,234,567.89");
    assert_eq!(money(Style::FR, 123456789, "EUR"), "1\u{202f}234\u{202f}567,89\u{a0}€");
    assert_eq!(money(Style::FR, 5, "EUR"), "0,05\u{a0}€");
    assert_eq!(money(Style::FR, -250, "EUR"), "-2,50\u{a0}€");
    assert_eq!(money(Style::EN_US, -250, "EUR"), "-€2.50");
    assert_eq!(money(Style::EN_US, 200, "XYZ"), "XYZ\u{a0}2.00");
}

/// `maximumFractionDigits: 2`: 20, 5.5, 20.5 (decimal comma in French).
#[test]
fn rates_with_at_most_two_decimals() {
    assert_eq!(hundredths(Style::EN_US, 2000), "20");
    assert_eq!(hundredths(Style::EN_US, 550), "5.5");
    assert_eq!(hundredths(Style::FR, 2050), "20,5");
    assert_eq!(hundredths(Style::FR, 1), "0,01");
}

/// The time zone is `TZ` (an unknown or empty one is UTC, as in Node).
#[test]
fn time_zone_comes_from_tz() {
    assert_eq!(local_tz(&Settings::development().with("TZ", "Europe/Paris")), PARIS);
    assert_eq!(local_tz(&Settings::development().with("TZ", "Not/AZone")), Tz::UTC);
    assert_eq!(local_tz(&Settings::development().with("TZ", "")), Tz::UTC);
}

/// Spanish, ready before it is offered (so adding it is data only): "18 de octubre de 2026 a las 14:05" (hours not
/// padded), "1234,56 €" but "12.345,67 €" (digits grouped from five on), every string from Node 22.
#[test]
fn spanish_formats() {
    let es = Style::of("es");
    assert_eq!(Style::of("es-ES"), es);
    assert_eq!(date_long(es, &at(2026, 10, 18, 12, 5), Tz::UTC), "18 de octubre de 2026");
    assert_eq!(date_long(es, &at(2026, 2, 1, 0, 0), Tz::UTC), "1 de febrero de 2026");
    assert_eq!(date_time_long_short(es, &at(2026, 10, 18, 12, 5), PARIS), "18 de octubre de 2026 a las 14:05");
    assert_eq!(date_time_long_short(es, &at(2025, 12, 31, 23, 0), PARIS), "1 de enero de 2026 a las 0:00");
    assert_eq!(date_time_long_short(es, &at(2026, 7, 14, 21, 59), PARIS), "14 de julio de 2026 a las 23:59");
    assert_eq!(money(es, 299, "EUR"), "2,99\u{a0}€");
    assert_eq!(money(es, 123456, "EUR"), "1234,56\u{a0}€");
    assert_eq!(money(es, 1234567, "EUR"), "12.345,67\u{a0}€");
    assert_eq!(money(es, 123456789, "EUR"), "1.234.567,89\u{a0}€");
    assert_eq!(money(es, 5, "EUR"), "0,05\u{a0}€");
    assert_eq!(money(es, -250, "EUR"), "-2,50\u{a0}€");
    assert_eq!(money(es, 200, "XYZ"), "2,00\u{a0}XYZ");
    assert_eq!(hundredths(es, 2000), "20");
    assert_eq!(hundredths(es, 550), "5,5");
    assert_eq!(hundredths(es, 2050), "20,5");
    assert_eq!(hundredths(es, 1), "0,01");
    assert_eq!(hundredths(es, 123456), "1234,56");
}

/// A tag picks its exact row, else its language's, else US English (as ICU falls back): `fr-CA` is French, `de` is
/// US English.
#[test]
fn styles_by_tag() {
    assert_eq!(Style::of("fr-FR"), Style::FR);
    assert_eq!(Style::of("fr-CA"), Style::FR);
    assert_eq!(Style::of("en-GB"), Style::EN_GB);
    assert_eq!(Style::of("en"), Style::EN_US);
    assert_eq!(Style::of("de"), Style::EN_US);
    assert_eq!(hundredths(Style::FR, 123450), "1\u{202f}234,5");
}
