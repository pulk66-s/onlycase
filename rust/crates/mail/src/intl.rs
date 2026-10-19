//! The `Intl` formats used by the emails, reproduced byte for byte (ICU of Node 22):
//! `DateTimeFormat(locale, { dateStyle: "long" [, timeStyle: "short"] [, timeZone] })`,
//! `NumberFormat(locale, { style: "currency", currency })` and `NumberFormat(locale, { maximumFractionDigits: 2 })`.
//!
//! Locales: `"en"` (US conventions: "October 18, 2026 at 2:05 PM", "€2.99"), `"en-GB"` ("18 October 2026 at 14:05"),
//! `"fr"` / `"fr-FR"` ("18 octobre 2026 à 14:05", "2,99 €" with a no-break space).

use chrono::{DateTime, Datelike, NaiveDateTime, TimeZone, Timelike};
use chrono_tz::Tz;
use platform::Settings;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Style {
    /// `en`, `en-US`.
    EnUs,
    /// `en-GB`.
    EnGb,
    /// `fr`, `fr-FR`.
    Fr,
}

impl Style {
    pub fn of(tag: &str) -> Style {
        match tag {
            "en-GB" => Style::EnGb,
            t if t.starts_with("fr") => Style::Fr,
            _ => Style::EnUs,
        }
    }
}

const EN_MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FR_MONTHS: [&str; 12] = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

/// The time zone Node formats dates in: `TZ` (an invalid or empty one is UTC), else the system's.
pub fn local_tz(settings: &Settings) -> Tz {
    match settings.var("TZ") {
        Some(tz) => tz.parse().unwrap_or(Tz::UTC),
        None => iana_time_zone::get_timezone().ok().and_then(|tz| tz.parse().ok()).unwrap_or(Tz::UTC),
    }
}

fn local(t: &NaiveDateTime, tz: Tz) -> DateTime<Tz> {
    tz.from_utc_datetime(t)
}

/// `dateStyle: "long"`.
pub fn date_long(style: Style, t: &NaiveDateTime, tz: Tz) -> String {
    let d = local(t, tz);
    let (day, month, year) = (d.day(), d.month0() as usize, d.year());
    match style {
        Style::EnUs => format!("{} {day}, {year}", EN_MONTHS[month]),
        Style::EnGb => format!("{day} {} {year}", EN_MONTHS[month]),
        Style::Fr => format!("{day} {} {year}", FR_MONTHS[month]),
    }
}

/// `dateStyle: "long", timeStyle: "short"`.
pub fn date_time_long_short(style: Style, t: &NaiveDateTime, tz: Tz) -> String {
    let d = local(t, tz);
    let date = date_long(style, t, tz);
    let (h, m) = (d.hour(), d.minute());
    match style {
        Style::EnUs => {
            let h12 = if h % 12 == 0 { 12 } else { h % 12 };
            format!("{date} at {h12}:{m:02} {}", if h < 12 { "AM" } else { "PM" })
        }
        Style::EnGb => format!("{date} at {h:02}:{m:02}"),
        Style::Fr => format!("{date} à {h:02}:{m:02}"),
    }
}

/// Digits of a non-negative integer with the locale's grouping (`,` in English, narrow no-break space in French).
fn grouped(style: Style, n: u64) -> String {
    let sep = if style == Style::Fr { '\u{202F}' } else { ',' };
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(sep);
        }
        out.push(c);
    }
    out
}

/// `NumberFormat(locale, { style: "currency", currency }).format(cents / 100)` for an amount in cents.
/// Only the euro has its symbol; any other code is written out (`USD 2.00`, `2,00 USD`).
pub fn money(style: Style, cents: i64, currency: &str) -> String {
    let neg = cents < 0;
    let abs = cents.unsigned_abs();
    let decimal = if style == Style::Fr { ',' } else { '.' };
    let amount = format!("{}{decimal}{:02}", grouped(style, abs / 100), abs % 100);
    let sign = if neg { "-" } else { "" };
    match (style, currency) {
        (Style::Fr, "EUR") => format!("{sign}{amount}\u{a0}€"),
        (_, "EUR") => format!("{sign}€{amount}"),
        (Style::Fr, code) => format!("{sign}{amount}\u{a0}{code}"),
        (_, code) => format!("{sign}{code}\u{a0}{amount}"),
    }
}

/// `NumberFormat(locale, { maximumFractionDigits: 2 }).format(hundredths / 100)`: e.g. a VAT rate in basis points.
pub fn hundredths(style: Style, value: i64) -> String {
    let neg = value < 0;
    let abs = value.unsigned_abs();
    let decimal = if style == Style::Fr { ',' } else { '.' };
    let frac = format!("{:02}", abs % 100);
    let frac = frac.trim_end_matches('0');
    let int = grouped(style, abs / 100);
    let body = if frac.is_empty() { int } else { format!("{int}{decimal}{frac}") };
    if neg && abs != 0 {
        format!("-{body}")
    } else {
        body
    }
}

/// The style of a `Locale` used as an Intl tag (`"en"` / `"fr"`).
pub fn style_of(locale: platform::Locale) -> Style {
    match locale {
        platform::Locale::En => Style::EnUs,
        platform::Locale::Fr => Style::Fr,
    }
}

