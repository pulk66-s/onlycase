//! Buying cases (`src/server/purchases.ts`): checks, spending limit, idempotency, payment confirmation.

use chrono::NaiveDateTime;
use sqlx::PgConnection;

use crate::draw::{fulfill_in_tx, lock_purchase, FulfillResult, LockedPurchase};
use platform::error::{Error, ErrorCode, Result};
use crate::limit::{apply_due_limit, assert_not_self_excluded};
use crate::test_budget::charge_test_budget;
use platform::db::new_id;
use crate::Economy;
use platform::Platform;

const WEEK: chrono::Duration = chrono::Duration::days(7);

/// 8 to 128 characters A-Z, a-z, 0-9, _ or - (Idempotency-Key header).
pub fn is_valid_idempotency_key(key: &str) -> bool {
    (8..=128).contains(&key.len()) && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub(crate) fn invalid_idempotency_key() -> Error {
    Error::with_message(ErrorCode::IDEMPOTENCY_CONFLICT, "Invalid Idempotency-Key (8 to 128 characters A-Z, 0-9, _ or -)")
}

pub struct CreatePurchase<'a> {
    pub user_id: &'a str,
    pub case_slug: &'a str,
    pub quantity: i32,
    /// Provided by the client (Idempotency-Key header): a double click creates only one purchase.
    pub idempotency_key: &'a str,
    pub provider: &'a str,
}

#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub struct Purchase {
    pub id: String,
    pub user_id: String,
    pub case_id: String,
    pub quantity: i32,
    pub amount_cents: i32,
    pub provider: String,
    pub status: String,
    pub kind: String,
    pub idempotency_key: String,
    pub created_at: NaiveDateTime,
}

pub(crate) const PURCHASE_COLUMNS: &str = r#"p."id", p."userId", p."caseId", p."quantity", p."amountCents", p."provider", p."status"::text AS "status",
    p."kind"::text AS "kind", p."idempotencyKey", p."createdAt""#;

/// Total committed over a rolling 7 days (pending purchases count, otherwise the limit can be bypassed).
pub async fn weekly_spend_cents(conn: &mut PgConnection, user_id: &str, now: NaiveDateTime) -> Result<i64> {
    Ok(sqlx::query_scalar(
        r#"SELECT COALESCE(SUM("amountCents"), 0)::bigint FROM "Purchase"
           WHERE "userId" = $1 AND "status" IN ('PENDING', 'PAID', 'FULFILLED') AND "createdAt" >= $2"#,
    )
    .bind(user_id)
    .bind(now - WEEK)
    .fetch_one(conn)
    .await?)
}

/// The client seed must have been chosen after the server seed hash was published, before any payment.
pub(crate) async fn assert_client_seed_bound(conn: &mut PgConnection, user_id: &str) -> Result<()> {
    let client_seed: Option<Option<String>> =
        sqlx::query_scalar(r#"SELECT "clientSeed" FROM "ServerSeed" WHERE "userId" = $1 AND "revealedAt" IS NULL"#)
            .bind(user_id)
            .fetch_optional(conn)
            .await?;
    match client_seed {
        Some(Some(_)) => Ok(()),
        _ => Err(Error::with_message(ErrorCode::CLIENT_SEED_REQUIRED, "Choose your client seed before opening a case.")),
    }
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct Buyer {
    age_verified_at: Option<NaiveDateTime>,
    withdrawal_waived_at: Option<NaiveDateTime>,
    self_excluded_until: Option<NaiveDateTime>,
    weekly_spend_limit_cents: Option<i32>,
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub(crate) struct SellableCase {
    pub id: String,
    pub price_cents: i32,
    pub bundle_price_cents: i32,
    pub active: bool,
    pub series_status: String,
    pub creator_active: bool,
    pub creator_user_id: String,
}

/// The case, if it can be opened by this user: on sale (case active, series LIVE, creator active) and not their own.
pub(crate) async fn sellable_case(conn: &mut PgConnection, slug: &str, user_id: &str, own_message: &str) -> Result<SellableCase> {
    let kase: Option<SellableCase> = sqlx::query_as(
        r#"SELECT c."id", c."priceCents", c."bundlePriceCents", c."active", s."status"::text AS "seriesStatus",
                  cr."active" AS "creatorActive", cr."userId" AS "creatorUserId"
           FROM "Case" c JOIN "Series" s ON s."id" = c."seriesId" JOIN "Creator" cr ON cr."id" = s."creatorId" WHERE c."slug" = $1"#,
    )
    .bind(slug)
    .fetch_optional(conn)
    .await?;
    let kase = kase.ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    if !kase.active || kase.series_status != "LIVE" || !kase.creator_active {
        return Err(Error::app(ErrorCode::CASE_UNAVAILABLE));
    }
    if kase.creator_user_id == user_id {
        return Err(Error::with_message(ErrorCode::OWN_CASE, own_message));
    }
    Ok(kase)
}

impl Economy {
    pub async fn weekly_spend_cents(&self, user_id: &str) -> Result<i64> {
        let mut conn = self.p.pool.acquire().await?;
        weekly_spend_cents(&mut conn, user_id, self.p.now()).await
    }

    pub async fn create_purchase(&self, input: CreatePurchase<'_>) -> Result<Purchase> {
        if input.quantity != 1 && input.quantity != 10 {
            return Err(Error::app(ErrorCode::INVALID_QUANTITY));
        }
        if !is_valid_idempotency_key(input.idempotency_key) {
            return Err(invalid_idempotency_key());
        }
        if let Some(existing) = self.find_by_idempotency_key(&input).await? {
            return Ok(existing);
        }
        assert_client_seed_bound(&mut *self.p.pool.acquire().await?, input.user_id).await?;

        match self.create_purchase_tx(&input).await {
            // Two requests with the same key at the same time: the second picks up the first one's purchase.
            Err(e) if e.is_unique_violation() => match self.find_by_idempotency_key(&input).await? {
                Some(again) => Ok(again),
                None => Err(e),
            },
            other => other,
        }
    }

    async fn create_purchase_tx(&self, input: &CreatePurchase<'_>) -> Result<Purchase> {
        let now = self.p.now();
        let mut tx = self.p.pool.begin().await?;
        apply_due_limit(&mut tx, input.user_id, now).await?;
        // User lock: two simultaneous purchases cannot exceed the limit together.
        let user: Option<Buyer> = sqlx::query_as(
            r#"SELECT "ageVerifiedAt", "withdrawalWaivedAt", "selfExcludedUntil", "weeklySpendLimitCents" FROM "User" WHERE "id" = $1 FOR UPDATE"#,
        )
        .bind(input.user_id)
        .fetch_optional(&mut *tx)
        .await?;
        let user = user.ok_or(Error::app(ErrorCode::UNAUTHENTICATED))?;
        self.p.flags.assert_age_verified(user.age_verified_at).await?;
        assert_not_self_excluded(user.self_excluded_until, now)?;
        if user.withdrawal_waived_at.is_none() {
            return Err(Error::with_message(
                ErrorCode::WITHDRAWAL_WAIVER_REQUIRED,
                "Confirm that you want immediate delivery and waive your right of withdrawal before your first purchase.",
            ));
        }

        let kase = sellable_case(&mut tx, input.case_slug, input.user_id, "You can't buy your own draws.").await?;
        if !crate::draw_pool::case_openable(&mut tx, &self.p.flags, &kase.id).await? {
            return Err(Error::app(ErrorCode::CASE_UNAVAILABLE));
        }
        let amount_cents = if input.quantity == 10 { kase.bundle_price_cents } else { kase.price_cents };
        if let Some(limit) = user.weekly_spend_limit_cents {
            let spent = weekly_spend_cents(&mut tx, input.user_id, now).await?;
            if spent + i64::from(amount_cents) > i64::from(limit) {
                return Err(Error::app(ErrorCode::SPEND_LIMIT_REACHED));
            }
        }
        charge_test_budget(&mut tx, &self.p.settings, input.user_id, input.provider, amount_cents).await?;

        let purchase: Purchase = sqlx::query_as(&format!(
            r#"INSERT INTO "Purchase" AS p ("id", "userId", "caseId", "quantity", "amountCents", "provider", "idempotencyKey", "createdAt")
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING {PURCHASE_COLUMNS}"#
        ))
        .bind(new_id())
        .bind(input.user_id)
        .bind(&kase.id)
        .bind(input.quantity)
        .bind(amount_cents)
        .bind(input.provider)
        .bind(input.idempotency_key)
        .bind(now)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(purchase)
    }

    async fn find_by_idempotency_key(&self, input: &CreatePurchase<'_>) -> Result<Option<Purchase>> {
        let row: Option<(String, Purchase)> = sqlx::query_as::<_, PurchaseWithSlug>(&format!(
            r#"SELECT c."slug", {PURCHASE_COLUMNS} FROM "Purchase" p JOIN "Case" c ON c."id" = p."caseId"
               WHERE p."userId" = $1 AND p."idempotencyKey" = $2"#
        ))
        .bind(input.user_id)
        .bind(input.idempotency_key)
        .fetch_optional(&self.p.pool)
        .await?
        .map(|r| (r.slug, r.purchase));
        match row {
            None => Ok(None),
            Some((slug, p)) if slug != input.case_slug || p.quantity != input.quantity => Err(Error::app(ErrorCode::IDEMPOTENCY_CONFLICT)),
            Some((_, p)) => Ok(Some(p)),
        }
    }

    /// Called when the provider confirms payment (webhook). Idempotent: a replayed webhook returns the draws already
    /// dealt instead of making new ones.
    ///
    /// Then, once committed: invoice, receipt and spending alert ([`after_payment`], waited for at most 5 s).
    pub async fn confirm_payment(&self, purchase_id: &str, provider_ref: &str) -> Result<FulfillResult> {
        let mut tx = self.p.pool.begin().await?;
        let p = lock_purchase(&mut tx, purchase_id).await?;
        if p.status == "PENDING" {
            sqlx::query(r#"UPDATE "Purchase" SET "status" = 'PAID', "paidAt" = $2, "providerRef" = $3 WHERE "id" = $1"#)
                .bind(purchase_id)
                .bind(self.p.now())
                .bind(provider_ref)
                .execute(&mut *tx)
                .await?;
        } else if p.status != "PAID" && p.status != "FULFILLED" {
            return Err(Error::with_vars(ErrorCode::PURCHASE_NOT_PAID, "Purchase is {status}", platform::vars! { "status" => &p.status }));
        }
        let result = fulfill_in_tx(&mut tx, &self.p, purchase_id).await?;
        tx.commit().await?;
        // Emails go out once the payment is committed; a slow or failing mail server never blocks or undoes the purchase.
        after_payment_bounded(&self.p, purchase_id).await;
        Ok(result)
    }
}

#[derive(sqlx::FromRow)]
struct PurchaseWithSlug {
    slug: String,
    #[sqlx(flatten)]
    purchase: Purchase,
}

/* ---------- After a payment ---------- */

/// How long a payment confirmation waits for its emails before answering (`Promise.race` with a 5 s timer). The
/// emails keep going in the background past that.
pub const AFTER_PAYMENT_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// `afterPayment`: what follows a committed payment: the invoice, the receipt, then the spending alert if a threshold
/// was crossed. Nothing for free openings and play money. Each step's failure is logged and doesn't stop the next one.
pub async fn after_payment(p: &Platform, purchase_id: &str) -> Result<()> {
    let row: Option<(String, String)> =
        sqlx::query_as(r#"SELECT "userId", "provider" FROM "Purchase" WHERE "id" = $1"#).bind(purchase_id).fetch_optional(&p.pool).await?;
    let Some((user_id, provider)) = row else { return Ok(()) };
    if crate::draw::FREE_PROVIDERS.contains(&provider.as_str()) || crate::test_budget::is_play_money(&p.settings, &provider) {
        return Ok(());
    }
    // The invoice exists whether or not the email goes through.
    if let Err(e) = crate::invoices::issue_invoice(p, purchase_id).await {
        eprintln!("invoice failed {e:?}");
    }
    if let Err(e) = send_receipt(p, purchase_id).await {
        eprintln!("receipt mail failed {e:?}");
    }
    if let Err(e) = crate::spend_alerts::check_spend_alert(p, &user_id).await {
        eprintln!("spend alert failed {e:?}");
    }
    Ok(())
}

/// Runs [`after_payment`] in the background and waits for it at most [`AFTER_PAYMENT_WAIT`]: a slow or failing mail
/// server never blocks or undoes the payment; errors are only logged.
pub async fn after_payment_bounded(p: &std::sync::Arc<Platform>, purchase_id: &str) {
    let (p, id) = (p.clone(), purchase_id.to_string());
    let task = tokio::spawn(async move { after_payment(&p, &id).await });
    match tokio::time::timeout(AFTER_PAYMENT_WAIT, task).await {
        Ok(Ok(Ok(()))) | Err(_) => {}
        Ok(Ok(Err(e))) => eprintln!("post-payment mails failed {e:?}"),
        Ok(Err(e)) => eprintln!("post-payment mails failed {e:?}"),
    }
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct ReceiptRecipient {
    email: String,
    locale: String,
    withdrawal_waived_at: Option<NaiveDateTime>,
}

/// `sendReceipt`: emails the invoice of a paid purchase (durable medium, L.221-13), at most once: the purchase is claimed
/// (`receiptSentAt`) first, and released again if anything fails so a later call can retry. Free openings have none.
pub async fn send_receipt(p: &Platform, purchase_id: &str) -> Result<()> {
    let claimed = sqlx::query(
        r#"UPDATE "Purchase" SET "receiptSentAt" = $2
           WHERE "id" = $1 AND "receiptSentAt" IS NULL AND "status" = 'FULFILLED' AND NOT ("provider" = ANY($3)) AND "amountCents" > 0"#,
    )
    .bind(purchase_id)
    .bind(p.now())
    .bind(crate::draw::FREE_PROVIDERS.map(String::from).to_vec())
    .execute(&p.pool)
    .await?;
    if claimed.rows_affected() == 0 {
        return Ok(());
    }
    let sent = async {
        let Some(inv) = crate::invoices::issue_invoice(p, purchase_id).await? else { return Ok(()) };
        let user: ReceiptRecipient = sqlx::query_as(r#"SELECT "email", "locale", "withdrawalWaivedAt" FROM "User" WHERE "id" = $1"#)
            .bind(&inv.user_id)
            .fetch_optional(&p.pool)
            .await?
            .ok_or_else(|| Error::internal("No User found"))?;
        let seller: mail::mails::SellerSnapshot = serde_json::from_value(inv.seller.clone()).map_err(|e| Error::internal(format!("invoice seller: {e}")))?;
        let receipt = mail::mails::Receipt {
            invoice_id: inv.id.clone(),
            number: inv.number.clone(),
            issued_at: inv.issued_at,
            waived_at: user.withdrawal_waived_at,
            item: inv.description.clone(),
            quantity: i64::from(inv.quantity),
            currency: inv.currency.clone(),
            provider: inv.payment_provider.clone(),
            total_cents: i64::from(inv.total_cents),
            net_cents: i64::from(inv.net_cents),
            vat_cents: i64::from(inv.vat_cents),
            vat_rate_bps: i64::from(inv.vat_rate_bps),
            seller,
        };
        let locale = platform::i18n::as_locale(Some(&user.locale));
        mail::send_mail(p, mail::mails::receipt(p, &user.email, &receipt, locale)).await
    }
    .await;
    if sent.is_err() {
        let _ = sqlx::query(r#"UPDATE "Purchase" SET "receiptSentAt" = NULL WHERE "id" = $1"#).bind(purchase_id).execute(&p.pool).await;
    }
    sent
}

/* ---------- Subscriptions ---------- */

const DAY_MS: i64 = 86_400_000;

/// `creditSubscriptionInTx` (lock order Purchase → Subscription): activates the subscription, moves it to its next
/// period and credits the period's cases. A renewal follows on from the previous period; the first period, or a renewal
/// late by more than a whole period (missed periods are never billed afterwards), starts now.
pub async fn credit_subscription_in_tx(conn: &mut PgConnection, p: &Platform, purchase: &LockedPurchase) -> Result<()> {
    let subscription_id = purchase.subscription_id.as_deref().ok_or(Error::app(ErrorCode::NOT_FOUND))?;
    let (status, current_end, interval_days): (String, Option<NaiveDateTime>, i32) =
        sqlx::query_as(r#"SELECT "status"::text, "currentPeriodEnd", "intervalDays" FROM "Subscription" WHERE "id" = $1 FOR UPDATE"#)
            .bind(subscription_id)
            .fetch_one(&mut *conn)
            .await?;
    let now = p.now();
    let interval = chrono::Duration::milliseconds(i64::from(interval_days) * DAY_MS);
    let prev_end = if status == "ACTIVE" { current_end } else { None };
    let start = match prev_end {
        Some(end) if end + interval > now => end,
        _ => now,
    };
    sqlx::query(
        r#"UPDATE "Subscription" SET "status" = 'ACTIVE', "currentPeriodStart" = $2, "currentPeriodEnd" = $3, "credits" = "credits" + $4,
           "endedAt" = NULL, "endReason" = NULL WHERE "id" = $1"#,
    )
    .bind(subscription_id)
    .bind(start)
    .bind(start + interval)
    .bind(purchase.quantity)
    .execute(&mut *conn)
    .await?;
    sqlx::query(r#"UPDATE "Purchase" SET "status" = 'FULFILLED', "fulfilledAt" = $2 WHERE "id" = $1"#).bind(&purchase.id).bind(now).execute(conn).await?;
    Ok(())
}

impl Economy {
    /// `confirmSubscriptionPayment`: the provider confirmed a subscription's billing period. Activates the subscription,
    /// moves it to its next period and credits the period's cases, then runs [`after_payment`]. Idempotent: a replayed
    /// webhook credits nothing more (and sends nothing). Returns whether this call credited the period.
    pub async fn confirm_subscription_payment(&self, purchase_id: &str, provider_ref: &str) -> Result<bool> {
        let mut tx = self.p.pool.begin().await?;
        let purchase = lock_purchase(&mut tx, purchase_id).await?;
        if purchase.kind != "SUBSCRIPTION" || purchase.subscription_id.is_none() {
            return Err(Error::app(ErrorCode::NOT_FOUND));
        }
        if purchase.status == "FULFILLED" {
            return Ok(false);
        }
        if purchase.status == "PENDING" {
            sqlx::query(r#"UPDATE "Purchase" SET "status" = 'PAID', "paidAt" = $2, "providerRef" = $3 WHERE "id" = $1"#)
                .bind(purchase_id)
                .bind(self.p.now())
                .bind(provider_ref)
                .execute(&mut *tx)
                .await?;
        } else if purchase.status != "PAID" {
            return Err(Error::with_vars(ErrorCode::PURCHASE_NOT_PAID, "Purchase is {status}", platform::vars! { "status" => &purchase.status }));
        }
        credit_subscription_in_tx(&mut tx, &self.p, &purchase).await?;
        tx.commit().await?;
        after_payment_bounded(&self.p, purchase_id).await;
        Ok(true)
    }
}
