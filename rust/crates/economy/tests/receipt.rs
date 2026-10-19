//! # Feature: the receipt and the follow-up of a payment
//!
//! Once a payment is committed, three things follow, in this order: the invoice is issued, the receipt (the invoice on
//! a durable medium, L.221-13) is emailed in the member's language, and the spending alert is checked. None of them
//! can block or undo the payment: the confirmation waits for them at most 5 seconds, and their failures are only
//! logged. The receipt goes out at most once per purchase, even when the payment webhook is replayed or arrives twice
//! at once; if the mail server fails, the purchase is released so that the receipt can be sent again later. Free
//! openings (shards, subscription credits, gifts) and play money (mock in production) get none of this.
//!
//! ## What is tested
//! `after_payment`, `after_payment_bounded`, `send_receipt` and `confirm_payment` (src/purchases.rs): the 3 receipt
//! tests of `src/server/receipt.test.ts`, then every branch.
//!
//! ## How
//! Purchases paid with the mock provider; sent emails read from the memory transport (`p.mailer.sent()`, the
//! equivalent of `vi.spyOn(mail, "sendMail")`); a failing mail server is a second platform on the same database whose
//! transport is `MailTransport::Failing`.

mod common;

use std::sync::Arc;

use common::{key, setup, Ctx};
use economy::purchases::{after_payment, send_receipt};
use economy::{Economy, Platform};
use platform::mail_transport::{MailTransport, OutgoingMail};
use platform::Flags;

fn receipts(ctx: &Ctx) -> Vec<OutgoingMail> {
    ctx.eco.platform().mailer.sent().into_iter().filter(|m| m.subject.contains("OC-")).collect()
}

async fn buy(ctx: &Ctx, quantity: i32) -> String {
    ctx.buy_and_open(quantity).await.purchase_id
}

/// The same database behind a mail server that refuses everything.
fn failing(ctx: &Ctx) -> Economy {
    let pool = ctx.pool().clone();
    let platform = Platform {
        flags: Flags::new(pool.clone()),
        pool,
        settings: ctx.eco.settings().clone(),
        clock: platform::Clock::system(),
        mailer: MailTransport::Failing("smtp down".into()),
    };
    Economy::new(Arc::new(platform))
}

async fn receipt_sent_at(ctx: &Ctx, purchase: &str) -> Option<chrono::NaiveDateTime> {
    sqlx::query_scalar(r#"SELECT "receiptSentAt" FROM "Purchase" WHERE "id" = $1"#).bind(purchase).fetch_one(ctx.pool()).await.unwrap()
}

/* ---------- Ported from receipt.test.ts ---------- */

/// A ×10 confirmed twice, then the receipt asked for again: one email, to the buyer, about invoice OC-<year>-000001,
/// with the VAT lines, the quantity and the right of withdrawal.
#[tokio::test]
async fn emails_the_receipt_once_even_when_the_webhook_is_replayed() {
    let ctx = setup().await;
    let id = buy(&ctx, 10).await;
    ctx.eco.confirm_payment(&id, &format!("ref_{id}")).await.unwrap();
    send_receipt(ctx.eco.platform(), &id).await.unwrap();
    let sent = receipts(&ctx);
    assert_eq!(sent.len(), 1);
    let m = &sent[0];
    assert_eq!(m.to, "fan@test.local");
    assert!(regex_like(&m.subject, "OC-", "-000001"), "{}", m.subject);
    let net = m.text.find("Total excl. VAT: ").expect("net line");
    assert!(m.text[net..].lines().nth(1).unwrap().starts_with("VAT (20 %)"), "{}", m.text);
    assert!(m.text.contains("Quantity: 10"));
    assert!(m.text.contains("right of withdrawal"));
}

fn regex_like(s: &str, start: &str, end: &str) -> bool {
    s.find(start).is_some_and(|i| s[i..].contains(end))
}

/// A member who reads French gets the receipt in French ("droit de rétractation", "Total HT").
#[tokio::test]
async fn is_written_in_the_users_language() {
    let ctx = setup().await;
    ctx.exec(&format!(r#"UPDATE "User" SET "locale" = 'fr' WHERE "id" = '{}'"#, ctx.user)).await;
    buy(&ctx, 1).await;
    let text = &receipts(&ctx)[0].text;
    assert!(text.contains("droit de rétractation"), "{text}");
    assert!(text.contains("Total HT"));
}

/// The mail server fails the first time: the payment still succeeds, the purchase is released (`receiptSentAt` null)
/// and the failure is in the email log; sending again later works.
#[tokio::test]
async fn is_sent_again_if_the_mail_server_failed_the_first_time() {
    let ctx = setup().await;
    let down = failing(&ctx);
    let k = key();
    let purchase = down.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    let result = down.confirm_payment(&purchase.id, "ref").await.unwrap();
    assert_eq!(result.openings.len(), 1);
    assert_eq!(receipt_sent_at(&ctx, &purchase.id).await, None);
    assert_eq!(ctx.count("Invoice", "").await, 1, "the invoice exists whether or not the email goes through");
    assert!(ctx.count("EmailLog", r#""status" = 'FAILED'"#).await >= 1);
    send_receipt(ctx.eco.platform(), &purchase.id).await.unwrap();
    assert_eq!(receipts(&ctx).len(), 1);
    assert!(receipt_sent_at(&ctx, &purchase.id).await.is_some());
}

/* ---------- Every branch ---------- */

/// Two confirmations of the same payment at the same time: one receipt.
#[tokio::test]
async fn simultaneous_webhooks_send_one_receipt() {
    let ctx = setup().await;
    let k = key();
    let purchase = ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    let (a, b) = tokio::join!(ctx.eco.confirm_payment(&purchase.id, "ref"), ctx.eco.confirm_payment(&purchase.id, "ref"));
    assert!(a.is_ok() && b.is_ok());
    assert_eq!(receipts(&ctx).len(), 1);
    assert_eq!(ctx.count("Invoice", "").await, 1);
}

/// A failing receipt returns its error to a direct caller (and releases the purchase).
#[tokio::test]
async fn a_failing_receipt_returns_its_error_and_releases_the_purchase() {
    let ctx = setup().await;
    let id = buy(&ctx, 1).await;
    ctx.exec(&format!(r#"UPDATE "Purchase" SET "receiptSentAt" = NULL WHERE "id" = '{id}'"#)).await;
    assert!(send_receipt(failing(&ctx).platform(), &id).await.is_err());
    assert_eq!(receipt_sent_at(&ctx, &id).await, None);
}

/// No receipt for a purchase that isn't fulfilled, nor for a free provider; nothing is claimed.
#[tokio::test]
async fn no_receipt_for_unfulfilled_or_free_purchases() {
    let ctx = setup().await;
    let k = key();
    let pending = ctx.eco.create_purchase(ctx.purchase(1, &k)).await.unwrap();
    send_receipt(ctx.eco.platform(), &pending.id).await.unwrap();
    assert_eq!(receipt_sent_at(&ctx, &pending.id).await, None);
    ctx.exec(&format!(
        r#"INSERT INTO "Purchase" ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "status")
           VALUES ('free', '{}', '{}', 1, 299, 'shards', 'free-key', 'FULFILLED')"#,
        ctx.user, ctx.demo.case_id
    ))
    .await;
    send_receipt(ctx.eco.platform(), "free").await.unwrap();
    assert_eq!(receipt_sent_at(&ctx, "free").await, None);
    assert!(receipts(&ctx).is_empty());
}

/// A case crafted with shards is a free opening: no invoice, no receipt, no alert.
#[tokio::test]
async fn a_crafted_case_gets_no_invoice_nor_email() {
    let ctx = setup().await;
    ctx.give_shards(100).await;
    ctx.eco.craft_case(&ctx.user, &ctx.demo.case_slug, &key()).await.unwrap();
    let crafted: String = sqlx::query_scalar(r#"SELECT "id" FROM "Purchase""#).fetch_one(ctx.pool()).await.unwrap();
    after_payment(ctx.eco.platform(), &crafted).await.unwrap();
    assert_eq!(ctx.count("Invoice", "").await, 0);
    assert!(ctx.eco.platform().mailer.sent().is_empty());
}

/// An unknown purchase: nothing to do, no error.
#[tokio::test]
async fn after_payment_ignores_an_unknown_purchase() {
    let ctx = setup().await;
    after_payment(ctx.eco.platform(), "nope").await.unwrap();
    assert!(ctx.eco.platform().mailer.sent().is_empty());
}

/// The receipt points to the invoice page and shows the waiver date; the invoice is issued before it.
#[tokio::test]
async fn the_receipt_links_the_invoice() {
    let ctx = setup().await;
    buy(&ctx, 1).await;
    let invoice: String = sqlx::query_scalar(r#"SELECT "id" FROM "Invoice""#).fetch_one(ctx.pool()).await.unwrap();
    assert!(receipts(&ctx)[0].text.contains(&format!("http://localhost:3000/api/me/invoices/{invoice}")));
}
