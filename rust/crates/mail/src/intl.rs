//! The `Intl` formats used by the emails and invoices, reproduced byte for byte (ICU of Node 22):
//! `DateTimeFormat(locale, { dateStyle: "long" [, timeStyle: "short"] [, timeZone] })`,
//! `NumberFormat(locale, { style: "currency", currency })` and `NumberFormat(locale, { maximumFractionDigits: 2 })`.
//!
//! Each format is a row of data (`STYLES`), chosen by the Intl tag: `"en"` (US conventions: "October 18, 2026 at
//! 2:05 PM", "€2.99"), `"en-GB"` ("18 October 2026 at 14:05"), `"fr"` ("18 octobre 2026 à 14:05", "2,99 €" with
//! no-break spaces) and `"es"` ("18 de octubre de 2026 a las 14:05", "1234,50 €": Spanish groups digits from 10 000 on),
//! ready before Spanish is offered so adding it needs no code here.

use chrono::{DateTime, Datelike, NaiveDateTime, TimeZone, Timelike};
use chrono_tz::Tz;
use platform::Settings;

/// The formats of one language and region.
#[derive(Debug, PartialEq, Eq)]
pub struct Style {
    /// Language tags served by this row: an exact tag, or a bare language for all its regions (`fr` serves `fr-CA`).
    pub tags: &'static [&'static str],
    pub months: [&'static str; 12],
    /// Long date with `{d}`, `{m}` (month name) and `{y}`.
    pub date: &'static str,
    /// Date and time with `{date}` and `{time}`.
    pub date_time: &'static str,
    /// 12-hour clock with AM/PM.
    pub clock12: bool,
    /// Hours on two digits ("09:05" rather than "9:05").
    pub hour_padded: bool,
    pub decimal: char,
    pub group: char,
    /// Fewest digits before the first group separator is used: 1 (1,234) or 2 (1234 but 12.345).
    pub min_grouping: usize,
    /// The currency after the amount ("2,99 €") rather than before ("€2.99").
    pub currency_after: bool,
}

const EN_MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/// Every known format. The first row is the fallback (Node's default locale, `en-US`).
pub const STYLES: &[Style] = &[
    Style {
        tags: &["en", "en-US"],
        months: EN_MONTHS,
        date: "{m} {d}, {y}",
        date_time: "{date} at {time}",
        clock12: true,
        hour_padded: false,
        decimal: '.',
        group: ',',
        min_grouping: 1,
        currency_after: false,
    },
    Style {
        tags: &["en-GB"],
        months: EN_MONTHS,
        date: "{d} {m} {y}",
        date_time: "{date} at {time}",
        clock12: false,
        hour_padded: true,
        decimal: '.',
        group: ',',
        min_grouping: 1,
        currency_after: false,
    },
    Style {
        tags: &["fr"],
        months: ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"],
        date: "{d} {m} {y}",
        date_time: "{date} à {time}",
        clock12: false,
        hour_padded: true,
        decimal: ',',
        group: '\u{202F}',
        min_grouping: 1,
        currency_after: true,
    },
    Style {
        tags: &["es"],
        months: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
        date: "{d} de {m} de {y}",
        date_time: "{date} a las {time}",
        clock12: false,
        hour_padded: false,
        decimal: ',',
        group: '.',
        min_grouping: 2,
        currency_after: true,
    },
];

impl Style {
    /// `en`, `en-US`.
    pub const EN_US: &'static Style = &STYLES[0];
    /// `en-GB`.
    pub const EN_GB: &'static Style = &STYLES[1];
    /// `fr`, `fr-FR`.
    pub const FR: &'static Style = &STYLES[2];

    /// The row of an Intl tag: the exact tag, else its language, else `en-US` (as ICU falls back).
    pub fn of(tag: &str) -> &'static Style {
        let lang = tag.split('-').next().unwrap_or(tag);
        STYLES
            .iter()
            .find(|s| s.tags.contains(&tag))
            .or_else(|| STYLES.iter().find(|s| s.tags.contains(&lang)))
            .unwrap_or(Style::EN_US)
    }
}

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

/// `dateStyle: "long"` of a calendar day.
pub fn long_day(style: &Style, year: i32, month0: usize, day: u32) -> String {
    style.date.replace("{d}", &day.to_string()).replace("{m}", style.months[month0]).replace("{y}", &year.to_string())
}

/// `dateStyle: "long"`.
pub fn date_long(style: &Style, t: &NaiveDateTime, tz: Tz) -> String {
    let d = local(t, tz);
    long_day(style, d.year(), d.month0() as usize, d.day())
}

/// `dateStyle: "long", timeStyle: "short"`.
pub fn date_time_long_short(style: &Style, t: &NaiveDateTime, tz: Tz) -> String {
    let d = local(t, tz);
    let (h, m) = (d.hour(), d.minute());
    let time = if style.clock12 {
        let h12 = if h % 12 == 0 { 12 } else { h % 12 };
        format!("{h12}:{m:02} {}", if h < 12 { "AM" } else { "PM" })
    } else if style.hour_padded {
        format!("{h:02}:{m:02}")
    } else {
        format!("{h}:{m:02}")
    };
    style.date_time.replace("{date}", &date_long(style, t, tz)).replace("{time}", &time)
}

/// Digits of a non-negative integer with the locale's grouping.
fn grouped(style: &Style, n: u64) -> String {
    let digits = n.to_string();
    if digits.len() < 3 + style.min_grouping {
        return digits;
    }
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(style.group);
        }
        out.push(c);
    }
    out
}

/// `NumberFormat(locale, { style: "currency", currency }).format(cents / 100)` for an amount in cents.
/// Only the euro has its symbol; any other code is written out (`USD 2.00`, `2,00 USD`).
pub fn money(style: &Style, cents: i64, currency: &str) -> String {
    let neg = cents < 0;
    let abs = cents.unsigned_abs();
    let amount = format!("{}{}{:02}", grouped(style, abs / 100), style.decimal, abs % 100);
    let sign = if neg { "-" } else { "" };
    match (style.currency_after, currency) {
        (true, code) => format!("{sign}{amount}\u{a0}{}", if code == "EUR" { "€" } else { code }),
        (false, "EUR") => format!("{sign}€{amount}"),
        (false, code) => format!("{sign}{code}\u{a0}{amount}"),
    }
}

/// `NumberFormat(locale, { maximumFractionDigits: 2 }).format(hundredths / 100)`: e.g. a VAT rate in basis points.
pub fn hundredths(style: &Style, value: i64) -> String {
    let neg = value < 0;
    let abs = value.unsigned_abs();
    let frac = format!("{:02}", abs % 100);
    let frac = frac.trim_end_matches('0');
    let int = grouped(style, abs / 100);
    let body = if frac.is_empty() { int } else { format!("{int}{}{frac}", style.decimal) };
    if neg && abs != 0 {
        format!("-{body}")
    } else {
        body
    }
}

/// The style of a `Locale` used as an Intl tag: its bare code (`"en"`, `"fr"`, `"es"`), as the Node emails pass it.
pub fn style_of(locale: platform::Locale) -> &'static Style {
    Style::of(locale.as_str())
}
