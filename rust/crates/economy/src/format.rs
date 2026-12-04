//! The `Intl` formatting the Node code uses for invoices and receipts: amounts (`Intl.NumberFormat(locale, { style:
//! "currency", currency })`), numbers with at most two decimals (`maximumFractionDigits: 2`) and long dates
//! (`Intl.DateTimeFormat(locale, { dateStyle: "long" })`), from the format table of `mail::intl`.
//!
//! Note: `locale` here is the bare language (`en` = American English, `fr` = French), as in the Node calls.

use chrono::{Datelike, NaiveDate};
use mail::intl::{self, Style};
use platform::Locale;

fn style(locale: Locale) -> &'static Style {
    Style::of(locale.as_str())
}

/// An amount in cents: `€2.99` / `2,99 €`.
pub fn money(cents: i64, currency: &str, locale: Locale) -> String {
    intl::money(style(locale), cents, currency)
}

/// A number given in hundredths, with at most two decimals and no trailing zero: 550 → `5.5` / `5,5`.
pub fn hundredths(value: i64, locale: Locale) -> String {
    intl::hundredths(style(locale), value)
}

/// A long date: `October 18, 2026` / `18 octobre 2026`.
pub fn long_date(d: NaiveDate, locale: Locale) -> String {
    intl::long_day(style(locale), d.year(), d.month0() as usize, d.day())
}
