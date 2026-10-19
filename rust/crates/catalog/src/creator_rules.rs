//! Creator business rules (`src/lib/creator-rules.ts`), shared by the studio and the subscription plans.

use platform::i18n::{translate, Locale};
use platform::Vars;

use crate::util::js_to_fixed;

pub const PRICE_MIN_CENTS: i64 = 99;
pub const PRICE_MAX_CENTS: i64 = 9_999;
/// The bundle of 10 must cost between 5x and 10x the unit price (a 50% discount at most).
pub const BUNDLE_MIN_FACTOR: i64 = 5;
pub const MIN_PHOTOS_TO_PUBLISH: i64 = 5;
pub const MAX_PHOTOS_PER_SERIES: i64 = 60;
/// Photos a creator can offer as a blurred teaser on the case page.
pub const MAX_PREVIEWS_PER_SERIES: i64 = 6;
/// Minimum rate of a rarity that contains photos (otherwise they would practically never come up).
pub const MIN_RATE: f64 = 0.001;

pub const PLAN_PRICE_MIN_CENTS: i64 = 99;
pub const PLAN_PRICE_MAX_CENTS: i64 = 19_999;
pub const PLAN_INTERVAL_MIN_DAYS: i64 = 1;
pub const PLAN_INTERVAL_MAX_DAYS: i64 = 90;
pub const PLAN_CASES_MIN: i64 = 1;
pub const PLAN_CASES_MAX: i64 = 30;
/// Plans a creator can offer at the same time.
pub const MAX_ACTIVE_PLANS: i64 = 5;

/// `HANDLE_RE`: `^[a-z0-9_]{3,24}$`.
pub fn is_valid_handle(h: &str) -> bool {
    (3..=24).contains(&h.len()) && h.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn is_integer(x: f64) -> bool {
    x.is_finite() && x.fract() == 0.0
}

/// `priceError(priceCents, bundlePriceCents, t)`: the first problem with a case's prices, translated, or `None`.
pub fn price_error(price_cents: f64, bundle_price_cents: f64, locale: Locale) -> Option<String> {
    if !is_integer(price_cents) || !is_integer(bundle_price_cents) {
        return Some(translate(locale, "Prices must be amounts in cents.", &Vars::new()));
    }
    if price_cents < PRICE_MIN_CENTS as f64 || price_cents > PRICE_MAX_CENTS as f64 {
        let vars = Vars::new()
            .with("min", js_to_fixed(PRICE_MIN_CENTS as f64 / 100.0, 2))
            .with("max", js_to_fixed(PRICE_MAX_CENTS as f64 / 100.0, 2));
        return Some(translate(locale, "The price of one opening must be between {min} € and {max} €.", &vars));
    }
    if bundle_price_cents > price_cents * 10.0 {
        return Some(translate(locale, "The bundle of 10 cannot cost more than 10 single openings.", &Vars::new()));
    }
    if bundle_price_cents < price_cents * BUNDLE_MIN_FACTOR as f64 {
        return Some(translate(locale, "The bundle of 10 must cost at least {factor} times the unit price.", &Vars::new().with("factor", BUNDLE_MIN_FACTOR)));
    }
    None
}

/// A plan's terms (`PlanTerms`), as numbers (JSON may carry non-integers).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlanTerms {
    pub price_cents: f64,
    pub interval_days: f64,
    pub cases_per_interval: f64,
}

pub fn is_free_plan(price_cents: f64) -> bool {
    price_cents == 0.0
}

/// `planIssue`: the first problem with a plan's terms, as an English template and its values, or `None`.
pub fn plan_issue(p: PlanTerms) -> Option<(&'static str, Vars)> {
    if !is_integer(p.price_cents)
        || (!is_free_plan(p.price_cents) && (p.price_cents < PLAN_PRICE_MIN_CENTS as f64 || p.price_cents > PLAN_PRICE_MAX_CENTS as f64))
    {
        return Some((
            "The subscription price must be 0 € (free) or between {min} € and {max} €.",
            Vars::new()
                .with("min", js_to_fixed(PLAN_PRICE_MIN_CENTS as f64 / 100.0, 2))
                .with("max", js_to_fixed(PLAN_PRICE_MAX_CENTS as f64 / 100.0, 2)),
        ));
    }
    if !is_integer(p.interval_days) || p.interval_days < PLAN_INTERVAL_MIN_DAYS as f64 || p.interval_days > PLAN_INTERVAL_MAX_DAYS as f64 {
        return Some(("The frequency must be between {min} and {max} days.", Vars::new().with("min", PLAN_INTERVAL_MIN_DAYS).with("max", PLAN_INTERVAL_MAX_DAYS)));
    }
    if !is_integer(p.cases_per_interval) || p.cases_per_interval < PLAN_CASES_MIN as f64 || p.cases_per_interval > PLAN_CASES_MAX as f64 {
        return Some(("A subscription gives between {min} and {max} cases per period.", Vars::new().with("min", PLAN_CASES_MIN).with("max", PLAN_CASES_MAX)));
    }
    None
}

/// `planError`: `planIssue`, translated.
pub fn plan_error(p: PlanTerms, locale: Locale) -> Option<String> {
    plan_issue(p).map(|(template, vars)| translate(locale, template, &vars))
}
