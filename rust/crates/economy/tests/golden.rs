//! # Feature: invoices, VAT and published odds read exactly as the Node service produced them
//!
//! An invoice is a legal document: the Rust service must print the same amounts, VAT rate, dates and wording as Node
//! (in English and French), split prices into net + VAT the same way, read `VAT_RATE_BPS` the same way, compute the same
//! creator revenue share (excluding VAT and PSP fees, `PSP_FEE_*` read the same way), raise the same spending alerts, and
//! publish the same "consolidated" odds (pity included) on the case pages.
//!
//! ## What is tested
//! `format::{money, hundredths, long_date}` (the `Intl` formatting of Node), `vat::{split_vat, vat_rate_bps}`,
//! `revenue_share::{creator_share_cents, psp_fee_cents, psp_fee_fixed_cents, psp_fee_bps}`, `spend_alert::spend_alert_level`, `invoice_html::invoice_html_in` and `stats::consolidated`.
//!
//! ## How
//! `tests/golden/economy.json` is produced by the TypeScript code itself (`TZ=UTC npx tsx rust/tools/economy-golden.ts`
//! from the repository root): 68 formatted values, 72 VAT splits, 14 `VAT_RATE_BPS` values, 480 creator shares (4 VAT
//! and fee settings × 12 amounts × with or without an invoice net × 5 shares), 15 `PSP_FEE_*` values, 55 spending situations,
//! 8 complete invoice pages (en/fr, draft and filled seller, HTML escaping, large amounts) and the consolidated odds of
//! 3 configurations. Every value is compared for exact equality (floats included).

use chrono::NaiveDateTime;
use draw_engine::DrawConfig;
use economy::format::{hundredths, long_date, money};
use economy::invoice_html::invoice_html_in;
use economy::invoices::Invoice;
use economy::revenue_share::{creator_share_cents, psp_fee_bps, psp_fee_cents, psp_fee_fixed_cents, ShareConfig};
use economy::spend_alert::spend_alert_level;
use economy::stats::consolidated;
use economy::vat::{split_vat, vat_rate_bps};
use platform::Locale;
use serde_json::Value;

fn golden() -> Value {
    serde_json::from_str(include_str!("golden/economy.json")).unwrap()
}

fn locale(v: &Value) -> Locale {
    Locale::parse(v.as_str().unwrap()).unwrap()
}

fn at(iso: &str) -> NaiveDateTime {
    platform::time::iso::parse(iso).unwrap()
}

/// Amounts (`€2.99` / `2,99 €` with French non-breaking spaces), VAT rates (`5.5` / `5,5`) and long dates
/// (`October 18, 2026` / `18 octobre 2026`) are formatted exactly like `Intl` in Node.
#[test]
fn amounts_rates_and_dates_are_formatted_like_intl() {
    for v in golden()["formats"].as_array().unwrap() {
        let l = locale(&v["locale"]);
        let out = match v["kind"].as_str().unwrap() {
            "money" => money(v["value"].as_i64().unwrap(), "EUR", l),
            "rate" => hundredths(v["value"].as_i64().unwrap(), l),
            _ => long_date(at(v["value"].as_str().unwrap()).date(), l),
        };
        assert_eq!(out, v["out"].as_str().unwrap(), "{v}");
    }
}

/// A price including VAT splits into the same net and VAT as `splitVat`, for 6 rates × 12 prices.
#[test]
fn vat_splits_like_node() {
    for v in golden()["vat"].as_array().unwrap() {
        let (net, vat) = split_vat(v["total"].as_i64().unwrap() as i32, v["rateBps"].as_i64().unwrap() as i32);
        assert_eq!((i64::from(net), i64::from(vat)), (v["netCents"].as_i64().unwrap(), v["vatCents"].as_i64().unwrap()), "{v}");
    }
}

/// `VAT_RATE_BPS` is read like `Number(env)`: integers from 0 to 3000 (spaces, `5.0`, `0x10`, `1e3` included), anything
/// else falls back to 20 %.
#[test]
fn the_vat_rate_variable_is_read_like_node() {
    for v in golden()["vatEnv"].as_array().unwrap() {
        assert_eq!(i64::from(vat_rate_bps(v["env"].as_str())), v["bps"].as_i64().unwrap(), "{v}");
    }
}

/// The creator's share: the invoice net (or the VAT split), minus the PSP fee, times the share, rounded down; never negative.
#[test]
fn the_creator_share_is_computed_like_node() {
    for v in golden()["share"].as_array().unwrap() {
        let c = &v["cfg"];
        let cfg = ShareConfig {
            vat_rate_bps: c["vatRateBps"].as_i64().unwrap() as i32,
            psp_fee_fixed_cents: c["pspFeeFixedCents"].as_i64().unwrap(),
            psp_fee_bps: c["pspFeeBps"].as_i64().unwrap(),
        };
        let amount = v["amountCents"].as_i64().unwrap();
        assert_eq!(psp_fee_cents(amount, &cfg), v["fee"].as_i64().unwrap(), "{v}");
        let share = creator_share_cents(amount, v["netCents"].as_i64(), v["bps"].as_i64().unwrap() as i32, &cfg);
        assert_eq!(share, v["share"].as_i64().unwrap(), "{v}");
    }
}

/// `PSP_FEE_FIXED_CENTS` (0 to 1000) and `PSP_FEE_BPS` (0 to 2000) are read like `Number(env)`; anything else is 0.
#[test]
fn the_psp_fee_variables_are_read_like_node() {
    for v in golden()["feeEnv"].as_array().unwrap() {
        assert_eq!(psp_fee_fixed_cents(v["env"].as_str()), v["fixed"].as_i64().unwrap(), "{v}");
        assert_eq!(psp_fee_bps(v["env"].as_str()), v["bps"].as_i64().unwrap(), "{v}");
    }
}

/// Spending alerts: HIGH_SPEND from 100 € without a limit, NEAR_LIMIT from 80 % of the limit, LIMIT_REACHED at the
/// limit, nothing for a paused (0 or negative) limit.
#[test]
fn spending_alert_levels_match() {
    for v in golden()["spend"].as_array().unwrap() {
        let level = spend_alert_level(v["spent"].as_i64().unwrap(), v["limit"].as_i64());
        assert_eq!(level, v["level"].as_str(), "{v}");
    }
}

/// The printable invoice is the same page, character for character, in English and French (draft banner while the
/// seller details still contain `[`, every printed value HTML-escaped).
#[test]
fn invoice_pages_are_identical() {
    for v in golden()["html"].as_array().unwrap() {
        let i = &v["invoice"];
        let inv = Invoice {
            id: i["id"].as_str().unwrap().into(),
            number: i["number"].as_str().unwrap().into(),
            year: i["year"].as_i64().unwrap() as i32,
            seq: i["seq"].as_i64().unwrap() as i32,
            purchase_id: i["purchaseId"].as_str().unwrap().into(),
            user_id: i["userId"].as_str().unwrap().into(),
            issued_at: at(i["issuedAt"].as_str().unwrap()),
            currency: i["currency"].as_str().unwrap().into(),
            vat_rate_bps: i["vatRateBps"].as_i64().unwrap() as i32,
            total_cents: i["totalCents"].as_i64().unwrap() as i32,
            net_cents: i["netCents"].as_i64().unwrap() as i32,
            vat_cents: i["vatCents"].as_i64().unwrap() as i32,
            description: i["description"].as_str().unwrap().into(),
            quantity: i["quantity"].as_i64().unwrap() as i32,
            payment_provider: i["paymentProvider"].as_str().unwrap().into(),
            customer_ref: i["customerRef"].as_str().unwrap().into(),
            seller: i["seller"].clone(),
        };
        let html = invoice_html_in(&inv, locale(&v["locale"]), &chrono::Utc);
        assert_eq!(html, v["html"].as_str().unwrap(), "{} {}", v["locale"], inv.description);
    }
}

/// The consolidated odds published on a case page (300 000 simulated draws) are the same numbers as Node's: rates,
/// mean openings per legendary and the histogram of openings needed, for pity on and off.
#[test]
fn consolidated_odds_match() {
    for v in golden()["consolidated"].as_array().unwrap() {
        let cfg = DrawConfig::parse(&v["config"]).unwrap();
        let ours = serde_json::to_value(consolidated(&cfg)).unwrap();
        assert_eq!(ours, v["summary"], "{}", v["name"]);
    }
}
