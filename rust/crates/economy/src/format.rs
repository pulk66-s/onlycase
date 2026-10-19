//! The `Intl` formatting the Node code uses, for the two supported languages (`en`, `fr`): amounts in euros
//! (`Intl.NumberFormat(locale, { style: "currency", currency })`), numbers with at most two decimals
//! (`maximumFractionDigits: 2`) and long dates (`Intl.DateTimeFormat(locale, { dateStyle: "long" })`).
//!
//! Note: `locale` here is the bare language (`en` = American English, `fr` = French), as in the Node calls.

use chrono::{Datelike, NaiveDate};
use platform::Locale;

/// French group separator (U+202F narrow no-break space) and the space before the currency (U+00A0).
const FR_GROUP: &str = "\u{202F}";
const FR_CURRENCY_SPACE: &str = "\u{00A0}";

fn group(n: u64, sep: &str) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push_str(sep);
        }
        out.push(c);
    }
    out
}

fn symbol(currency: &str) -> &str {
    match currency {
        "EUR" => "€",
        other => other,
    }
}

/// An amount in cents: `€2.99` / `2,99 €`.
pub fn money(cents: i64, currency: &str, locale: Locale) -> String {
    let sign = if cents < 0 { "-" } else { "" };
    let abs = cents.unsigned_abs();
    let (units, hundredths) = (abs / 100, abs % 100);
    match locale {
        Locale::En => format!("{sign}{}{}.{hundredths:02}", symbol(currency), group(units, ",")),
        Locale::Fr => format!("{sign}{},{hundredths:02}{FR_CURRENCY_SPACE}{}", group(units, FR_GROUP), symbol(currency)),
    }
}

/// A number given in hundredths, with at most two decimals and no trailing zero: 550 → `5.5` / `5,5`.
pub fn hundredths(value: i64, locale: Locale) -> String {
    let sign = if value < 0 { "-" } else { "" };
    let abs = value.unsigned_abs();
    let (units, frac) = (abs / 100, abs % 100);
    let (group_sep, decimal) = match locale {
        Locale::En => (",", "."),
        Locale::Fr => (FR_GROUP, ","),
    };
    let int = group(units, group_sep);
    if frac == 0 {
        return format!("{sign}{int}");
    }
    let frac = format!("{frac:02}");
    format!("{sign}{int}{decimal}{}", frac.trim_end_matches('0'))
}

const EN_MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FR_MONTHS: [&str; 12] = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

/// A long date: `October 18, 2026` / `18 octobre 2026`.
pub fn long_date(d: NaiveDate, locale: Locale) -> String {
    let m = d.month0() as usize;
    match locale {
        Locale::En => format!("{} {}, {}", EN_MONTHS[m], d.day(), d.year()),
        Locale::Fr => format!("{} {} {}", d.day(), FR_MONTHS[m], d.year()),
    }
}
