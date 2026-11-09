//! # Feature: what each email says
//!
//! Beyond byte equality (`golden.rs`), the content the business relies on: the receipt is the invoice on a durable
//! medium (number, VAT split, quantity, the waiver of the right of withdrawal) in the member's language; the spending
//! alert warns at 80 % of the weekly limit, at the limit, and above 100 € a week without a limit; the self-exclusion
//! email gives the end date; the access-request email lists the one-click links only when they exist.
//!
//! ## What is tested
//! `mails::{receipt, spend_alert, spend_alert_level, self_exclusion, access_requested, feature_requested, verify, reset}`
//! (src/mails.rs).
//!
//! ## How
//! The template assertions of `src/server/receipt.test.ts`, plus one test per branch of the other templates.

mod common;

use chrono::NaiveDate;
use common::{golden_settings, offline};
use mail::access_email::{AccessLinks, RequestInfo};
use mail::mails::{self, spend_alert_level, FeatureRequestInfo, Receipt, SellerSnapshot, SpendAlertLevel};
use platform::Locale;

fn receipt(quantity: i64) -> Receipt {
    Receipt {
        invoice_id: "inv".into(),
        number: "OC-2026-000001".into(),
        issued_at: NaiveDate::from_ymd_opt(2026, 10, 18).unwrap().and_hms_opt(12, 0, 0).unwrap(),
        waived_at: None,
        item: "Case Golden Hour".into(),
        quantity,
        currency: "EUR".into(),
        provider: "mock".into(),
        total_cents: 2690,
        net_cents: 2242,
        vat_cents: 448,
        vat_rate_bps: 2000,
        seller: SellerSnapshot { name: "S".into(), form: "SAS".into(), capital: "1".into(), registration: "R".into(), vat: "V".into(), address: "A".into(), email: "e@x".into() },
    }
}

/// The receipt carries the invoice number in its subject, the VAT split ("Total excl. VAT … VAT (20 %)"), the quantity
/// and the loss of the right of withdrawal.
#[tokio::test]
async fn the_receipt_details_the_invoice() {
    let p = offline(golden_settings());
    let m = mails::receipt(&p, "r@test.local", &receipt(10), Locale::En);
    assert_eq!((m.to.as_str(), m.kind.as_str()), ("r@test.local", "RECEIPT"));
    assert!(m.subject.contains("OC-2026-000001"));
    assert!(m.text.contains("Total excl. VAT: €22.42\nVAT (20 %): €4.48"), "{}", m.text);
    assert!(m.text.contains("Quantity: 10"));
    assert!(m.text.contains("right of withdrawal"));
    assert!(m.text.contains("https://onlycase.fr/api/me/invoices/inv"));
    assert!(m.html.is_none());
}

/// In French: "Total HT", "droit de rétractation".
#[tokio::test]
async fn the_receipt_is_written_in_the_members_language() {
    let p = offline(golden_settings());
    let m = mails::receipt(&p, "r@test.local", &receipt(1), Locale::Fr);
    assert!(m.text.contains("droit de rétractation"));
    assert!(m.text.contains("Total HT"));
}

/// Without a waiver date, the issue date is printed as the date the member acknowledged it.
#[tokio::test]
async fn the_waiver_date_falls_back_to_the_issue_date() {
    let p = offline(golden_settings());
    let m = mails::receipt(&p, "r@test.local", &receipt(1), Locale::En);
    assert_eq!(m.text.matches("October 18, 2026 at 2:00 PM").count(), 2);
}

/// Alert levels: none below 80 % of the limit, NEAR_LIMIT from 80 %, LIMIT_REACHED at the limit, nothing with a zero
/// limit (purchases paused), HIGH_SPEND from 100 € without a limit.
#[test]
fn spend_alert_levels() {
    assert_eq!(spend_alert_level(7999, Some(10_000)), None);
    assert_eq!(spend_alert_level(8000, Some(10_000)), Some(SpendAlertLevel::NearLimit));
    assert_eq!(spend_alert_level(10_000, Some(10_000)), Some(SpendAlertLevel::LimitReached));
    assert_eq!(spend_alert_level(500, Some(0)), None);
    assert_eq!(spend_alert_level(9_999, None), None);
    assert_eq!(spend_alert_level(10_000, None), Some(SpendAlertLevel::HighSpend));
}

/// Each alert level has its own sentence; all end with the help line and how to turn the alerts off.
#[tokio::test]
async fn each_spend_alert_has_its_message() {
    let p = offline(golden_settings());
    let near = mails::spend_alert(&p, "a@x.fr", SpendAlertLevel::NearLimit, 8500, Some(10_000), Locale::En);
    assert!(near.text.starts_with("You have spent €85.00 over the last 7 days, close to your weekly limit of €100.00."));
    let reached = mails::spend_alert(&p, "a@x.fr", SpendAlertLevel::LimitReached, 10_000, Some(10_000), Locale::En);
    assert!(reached.text.starts_with("You have reached your weekly spending limit of €100.00"));
    let high = mails::spend_alert(&p, "a@x.fr", SpendAlertLevel::HighSpend, 12_000, None, Locale::En);
    assert!(high.text.starts_with("You have spent €120.00 over the last 7 days and you have not set a spending limit."));
    for m in [near, reached, high] {
        assert_eq!((m.kind.as_str(), m.subject.as_str()), ("SPEND_ALERT", "Spending alert on OnlyCase"));
        assert!(m.text.contains("https://onlycase.fr/#limite"));
        assert!(m.text.ends_with("You can turn these alerts off in your profile."));
    }
}

/// The self-exclusion email gives the end date in the member's language.
#[tokio::test]
async fn self_exclusion_gives_the_end_date() {
    let p = offline(golden_settings());
    let until = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap().and_hms_opt(12, 0, 0).unwrap();
    let fr = mails::self_exclusion(&p, "a@x.fr", &until, Locale::Fr);
    assert!(fr.text.contains("1 décembre 2026"), "{}", fr.text);
    assert_eq!(fr.kind, "SELF_EXCLUSION");
    assert!(mails::self_exclusion(&p, "a@x.fr", &until, Locale::En).text.contains("until December 1, 2026."));
}

/// The access-request text: creator line only for creators, the quoted message only when there is one, the one-click
/// links only when both exist, then the panel link.
#[test]
fn access_request_text_lines() {
    let links = |signed: bool| AccessLinks {
        panel: "P".into(),
        approve: signed.then(|| "A".into()),
        reject: signed.then(|| "R".into()),
    };
    let req = |creator, message: Option<&str>| RequestInfo { email: "e@x".into(), first_name: "Ana".into(), last_name: String::new(), username: None, creator, message: message.map(Into::into), created_at: None, referrer: None };
    let plain = mails::access_requested("boss@x", &req(false, None), &links(false), Locale::En);
    assert_eq!(plain.text, "Ana (e@x) asked to join the beta.\nApprove or decline it in the moderation panel, \"Beta access\" tab:\nP");
    let full = mails::access_requested("boss@x", &req(true, Some("hi")), &links(true), Locale::En);
    assert_eq!(
        full.text,
        "Ana (e@x) asked to join the beta.\nThey would like to publish collections as a creator.\n\n« hi »\n\nAccept: A\nDecline: R\n\nApprove or decline it in the moderation panel, \"Beta access\" tab:\nP"
    );
    assert_eq!(full.subject, "New OnlyCase beta access request: Ana");
    assert!(full.html.is_some());
}

/// Feature request notification: attachments listed only when there are some.
#[test]
fn feature_request_lists_attachments() {
    let req = |files: Vec<&str>| FeatureRequestInfo { title: "T".into(), description: "D".into(), author: "ana".into(), files: files.into_iter().map(Into::into).collect() };
    let none = mails::feature_requested("b@x", &req(vec![]), "L", Locale::En);
    assert_eq!(none.text, "@ana suggested a feature:\n\nT\n\nD\n\nAccept it, turn it down or update its progress on the board:\nL");
    let some = mails::feature_requested("b@x", &req(vec!["a.png", "b.zip"]), "L", Locale::En);
    assert!(some.text.contains("Attachments:\n- a.png\n- b.zip\n"));
}

/// Account emails carry their one-time link and their kind (VERIFY, RESET…) for the email log.
#[test]
fn account_emails_carry_their_link_and_kind() {
    let v = mails::verify("a@x", "https://l/v", Locale::En);
    assert_eq!(v.kind, "VERIFY");
    assert!(v.text.contains("https://l/v") && v.text.contains("24 hours"));
    let r = mails::reset("a@x", "https://l/r", Locale::Fr);
    assert_eq!(r.kind, "RESET");
    assert!(r.text.contains("https://l/r"));
    assert_eq!(mails::access_granted("a@x", "L", Locale::En).kind, "ACCESS_GRANTED");
    assert_eq!(mails::access_approved("a@x", "Ana", "L", Locale::En).kind, "ACCESS_APPROVED");
    assert_eq!(mails::access_rejected("a@x", "Ana", Locale::En).kind, "ACCESS_REJECTED");
}
