//! # Feature: invoices of paid purchases
//!
//! Every fulfilled, paid purchase gets exactly one invoice: numbered per year without gaps (`OC-2026-000001`, from a
//! counter incremented in the same transaction), with the VAT split out (20 % unless `VAT_RATE_BPS` says otherwise),
//! the seller details frozen at issue time and a short customer reference. Free openings (shards, subscription credits,
//! streak or referral gifts) and zero-amount purchases have none. A member only ever sees their own invoices, which
//! they can search and page through.
//!
//! ## What is tested
//! `issue_invoice`, `list_invoices`, `get_invoice`, `search_invoices` (src/invoices.rs), and the invoice page
//! (`invoice_html`, escaping and language). The receipt email is tested in `receipt.rs`.
//!
//! ## How
//! Real purchases paid with the mock provider (`Ctx::buy_and_open`): the payment confirmation issues the invoice
//! (`afterPayment`), and calling `issue_invoice` again returns it. Other states (free provider, subscription period,
//! unpaid) are written in SQL.

mod common;

use chrono::Datelike;
use common::{setup, setup_with, Ctx};
use economy::invoice_html::invoice_html;
use economy::invoices::{get_invoice, issue_invoice, list_invoices, search_invoices, InvoiceQuery};
use economy::Settings;
use platform::Locale;
use test_support::{create_user, NewUser};

async fn bought(ctx: &Ctx, quantity: i32) -> String {
    ctx.buy_and_open(quantity).await.purchase_id
}

fn year() -> i32 {
    chrono::Utc::now().year()
}

/// Two purchases get OC-<year>-000001 and 000002, net + VAT = total at 20 %, issuing again returns the same invoice,
/// and the list is newest first (the TypeScript "numbers invoices without gaps" test).
#[tokio::test]
async fn numbers_invoices_without_gaps_splits_the_vat_and_issues_one_per_purchase() {
    let ctx = setup().await;
    let p = ctx.eco.platform();
    let (a, b) = (bought(&ctx, 1).await, bought(&ctx, 10).await);
    let ia = issue_invoice(p, &a).await.unwrap().unwrap();
    let ib = issue_invoice(p, &b).await.unwrap().unwrap();
    assert_eq!((ia.number.clone(), ib.number.clone()), (format!("OC-{}-000001", year()), format!("OC-{}-000002", year())));
    assert_eq!(ia.net_cents + ia.vat_cents, ia.total_cents);
    assert_eq!((ia.vat_rate_bps, ia.total_cents, ia.net_cents, ia.vat_cents), (2000, 299, 249, 50));
    assert_eq!(issue_invoice(p, &a).await.unwrap().unwrap().id, ia.id);
    assert_eq!(ctx.count("Invoice", "").await, 2);
    let listed: Vec<String> = list_invoices(p, &ctx.user).await.unwrap().into_iter().map(|i| i.number).collect();
    assert_eq!(listed, vec![ib.number.clone(), ia.number.clone()]);
}

/// The invoice copies the purchase: description "series · case", quantity, provider, currency, the last 8 characters
/// of the member id in capitals, and the seller details of `COMPANY` in the JSON key order.
#[tokio::test]
async fn an_invoice_records_the_purchase_and_the_seller_at_issue_time() {
    let ctx = setup().await;
    let p = ctx.eco.platform();
    let inv = issue_invoice(p, &bought(&ctx, 10).await).await.unwrap().unwrap();
    assert_eq!(inv.description, "Golden Hour · Case Golden Hour");
    assert_eq!((inv.quantity, inv.payment_provider.as_str(), inv.currency.as_str(), inv.total_cents), (10, "mock", "EUR", 2690));
    let tail: String = ctx.user.chars().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect();
    assert_eq!(inv.customer_ref, tail.to_uppercase());
    assert_eq!(serde_json::to_string(&inv.seller).unwrap(), serde_json::to_string(&economy::invoices::seller_now()).unwrap());
    assert_eq!((inv.year, inv.seq), (year(), 1));
}

/// Simultaneous issues of the same purchase give one invoice (the loser of the race returns the winner's).
#[tokio::test]
async fn simultaneous_issues_of_one_purchase_give_one_invoice() {
    let ctx = setup().await;
    let p = ctx.eco.platform().clone();
    let purchase = bought(&ctx, 1).await;
    let tasks: Vec<_> = (0..4)
        .map(|_| {
            let (p, purchase) = (p.clone(), purchase.clone());
            tokio::spawn(async move { issue_invoice(&p, &purchase).await.unwrap().unwrap().id })
        })
        .collect();
    let mut ids = Vec::new();
    for t in tasks {
        ids.push(t.await.unwrap());
    }
    ids.dedup();
    assert_eq!(ids.len(), 1);
    assert_eq!(ctx.count("Invoice", "").await, 1);
}

/// Simultaneous issues of different purchases never share or skip a number.
#[tokio::test]
async fn simultaneous_issues_of_different_purchases_keep_the_sequence_gapless() {
    let ctx = setup().await;
    let p = ctx.eco.platform().clone();
    let mut purchases = Vec::new();
    for _ in 0..5 {
        purchases.push(bought(&ctx, 1).await);
    }
    let tasks: Vec<_> = purchases.into_iter().map(|id| {
        let p = p.clone();
        tokio::spawn(async move { issue_invoice(&p, &id).await.unwrap().unwrap().seq })
    }).collect();
    let mut seqs = Vec::new();
    for t in tasks {
        seqs.push(t.await.unwrap());
    }
    seqs.sort();
    assert_eq!(seqs, vec![1, 2, 3, 4, 5]);
}

/// No invoice for a purchase that is not fulfilled, nor for a free provider (shards, free, referral); no number is
/// consumed either. (A zero amount, also refused by `issueInvoice`, can't be stored for a paid provider: the database
/// forbids it. "streak" and "subscription" need a reward or subscription row, and are free providers all the same.)
#[tokio::test]
async fn free_and_unfulfilled_purchases_have_no_invoice() {
    let ctx = setup().await;
    let p = ctx.eco.platform();
    let k = common::key();
    let pending = ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    assert_eq!(issue_invoice(p, &pending.id).await.unwrap(), None);
    for provider in ["shards", "free", "referral"] {
        ctx.exec(&format!(
            r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status")
               VALUES ('p-{provider}', '{}', '{}', 1, 299, '{provider}', 'key-{provider}', 'FULFILLED')"#,
            ctx.user, ctx.demo.case_id
        ))
        .await;
        assert_eq!(issue_invoice(p, &format!("p-{provider}")).await.unwrap(), None, "{provider}");
    }
    assert_eq!(ctx.count("InvoiceCounter", "").await, 0);
}

/// An unknown purchase is an unexpected error (Prisma's findUniqueOrThrow), not a business refusal.
#[tokio::test]
async fn an_unknown_purchase_is_an_internal_error() {
    let ctx = setup().await;
    let err = issue_invoice(ctx.eco.platform(), "nope").await.unwrap_err();
    assert_eq!(err.code(), None);
}

/// A subscription period is invoiced as "plan · series · case".
#[tokio::test]
async fn a_subscription_period_names_its_plan() {
    let ctx = setup().await;
    let (user, creator, case) = (&ctx.user, &ctx.demo.creator_id, &ctx.demo.case_id);
    ctx.exec(&format!(r#"INSERT INTO "SubscriptionPlan" ("id", "creatorId", "caseId", "name", "priceCents", "intervalDays", "casesPerInterval") VALUES ('plan', '{creator}', '{case}', 'Monthly', 999, 30, 4)"#)).await;
    ctx.exec(&format!(r#"INSERT INTO "Subscription" ("id", "userId", "planId", "priceCents", "intervalDays", "casesPerInterval") VALUES ('sub', '{user}', 'plan', 999, 30, 4)"#)).await;
    ctx.exec(&format!(
        r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "kind", "status", "subscriptionId")
           VALUES ('period', '{user}', '{case}', 4, 999, 'mock', 'period-key', 'SUBSCRIPTION', 'FULFILLED', 'sub')"#
    ))
    .await;
    let inv = issue_invoice(ctx.eco.platform(), "period").await.unwrap().unwrap();
    assert_eq!(inv.description, "Monthly · Golden Hour · Case Golden Hour");
    assert_eq!((inv.quantity, inv.total_cents), (4, 999));
}

/// `VAT_RATE_BPS=550` applies 5.5 %.
#[tokio::test]
async fn the_vat_rate_comes_from_the_environment() {
    let ctx = setup_with(Settings::development().with("VAT_RATE_BPS", "550")).await;
    let inv = issue_invoice(ctx.eco.platform(), &bought(&ctx, 10).await).await.unwrap().unwrap();
    assert_eq!((inv.vat_rate_bps, inv.net_cents, inv.vat_cents), (550, 2550, 140));
}

/// Search: ascending order and page size, number search case-insensitively, minimum amount, nothing found; then
/// pages, date range, maximum amount and the 5..100 page size bounds.
#[tokio::test]
async fn invoices_can_be_searched_and_paged() {
    let ctx = setup().await;
    let p = ctx.eco.platform();
    let ia = issue_invoice(p, &bought(&ctx, 1).await).await.unwrap().unwrap();
    let ib = issue_invoice(p, &bought(&ctx, 10).await).await.unwrap().unwrap();
    let user = ctx.user.as_str();
    let search = |q: InvoiceQuery| async move { search_invoices(p, user, &q).await.unwrap() };

    let page = search(InvoiceQuery { page_size: Some(5.0), order: Some("asc".into()), ..Default::default() }).await;
    assert_eq!((page.total, page.page, page.page_size), (2, 1, 5));
    assert_eq!(page.invoices.iter().map(|i| i.number.clone()).collect::<Vec<_>>(), vec![ia.number.clone(), ib.number.clone()]);
    assert_eq!(search(InvoiceQuery { q: Some(ib.number.to_lowercase()), ..Default::default() }).await.total, 1);
    assert_eq!(search(InvoiceQuery { q: Some("  golden hour ".into()), ..Default::default() }).await.total, 2);
    let min = search(InvoiceQuery { min_cents: Some(i64::from(ib.total_cents)), ..Default::default() }).await;
    assert_eq!(min.invoices.iter().map(|i| i.number.clone()).collect::<Vec<_>>(), vec![ib.number.clone()]);
    assert_eq!(search(InvoiceQuery { max_cents: Some(299), ..Default::default() }).await.total, 1);
    assert_eq!(search(InvoiceQuery { q: Some("no-such-thing".into()), ..Default::default() }).await.total, 0);
    // Like Prisma's `contains`, `%` and `_` are not escaped: they act as wildcards.
    assert_eq!(search(InvoiceQuery { q: Some("%".into()), ..Default::default() }).await.total, 2);
    assert_eq!(search(InvoiceQuery { q: Some("OC_".into()), ..Default::default() }).await.total, 2);

    let second = search(InvoiceQuery { page: Some(2.0), page_size: Some(1.0), ..Default::default() }).await;
    assert_eq!((second.page, second.page_size, second.invoices.len()), (2, 5, 0), "page size is at least 5");
    assert_eq!(search(InvoiceQuery { page_size: Some(1000.0), page: Some(0.0), ..Default::default() }).await.page_size, 100);
    assert_eq!(search(InvoiceQuery { page: Some(-3.7), ..Default::default() }).await.page, 1);
    let tomorrow = p.now() + chrono::Duration::days(1);
    assert_eq!(search(InvoiceQuery { from: Some(tomorrow), ..Default::default() }).await.total, 0);
    assert_eq!(search(InvoiceQuery { to: Some(tomorrow), ..Default::default() }).await.total, 2);
}

/// Another member gets nothing; the page escapes what it prints and follows the language (French: "Total TTC").
#[tokio::test]
async fn an_invoice_is_private_to_its_customer_and_escapes_what_it_prints() {
    let ctx = setup().await;
    let p = ctx.eco.platform();
    let inv = issue_invoice(p, &bought(&ctx, 1).await).await.unwrap().unwrap();
    let other = create_user(ctx.pool(), NewUser { email: "o@test.local", username: "o", ..Default::default() }).await;
    assert_eq!(get_invoice(p, &other, &inv.id).await.unwrap(), None);
    assert_eq!(get_invoice(p, &ctx.user, &inv.id).await.unwrap().unwrap().id, inv.id);
    let html = invoice_html(&economy::invoices::Invoice { description: "<script>alert(1)</script>".into(), ..inv.clone() }, Locale::Fr);
    assert!(!html.contains("<script>alert"));
    assert!(html.contains("Total TTC"));
    assert!(html.contains(&inv.number));
}
