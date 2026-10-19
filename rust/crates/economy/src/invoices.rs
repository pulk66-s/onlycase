//! Invoices (`src/server/invoices.ts`): numbered per year without gaps, VAT split, seller details frozen at issue time.

use chrono::{Datelike, NaiveDateTime};
use platform::error::{Error, Result};
use platform::time::iso;
use platform::Platform;
use serde::Serialize;
use serde_json::{json, Value};

use crate::company::COMPANY;
use crate::draw::FREE_PROVIDERS;
use crate::vat::{split_vat, vat_rate_bps};

/// Seller details as they are now (`sellerNow()`), in the key order of the JSON column.
pub fn seller_now() -> Value {
    json!({
        "name": COMPANY.legal_name, "form": COMPANY.form, "capital": COMPANY.capital, "registration": COMPANY.registration,
        "vat": COMPANY.vat, "address": COMPANY.address, "email": COMPANY.email,
    })
}

/// A full `Invoice` row.
#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct Invoice {
    pub id: String,
    pub number: String,
    pub year: i32,
    pub seq: i32,
    pub purchase_id: String,
    pub user_id: String,
    #[serde(with = "iso")]
    pub issued_at: NaiveDateTime,
    pub currency: String,
    pub vat_rate_bps: i32,
    pub total_cents: i32,
    pub net_cents: i32,
    pub vat_cents: i32,
    pub description: String,
    pub quantity: i32,
    pub payment_provider: String,
    pub customer_ref: String,
    /// `SellerSnapshot`: name, form, capital, registration, vat, address, email.
    pub seller: Value,
}

const INVOICE_COLUMNS: &str = r#""id", "number", "year", "seq", "purchaseId", "userId", "issuedAt", "currency", "vatRateBps", "totalCents",
    "netCents", "vatCents", "description", "quantity", "paymentProvider", "customerRef", "seller""#;

/// What the invoice lists show of an invoice.
#[derive(Debug, Clone, PartialEq, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
pub struct InvoiceSummary {
    pub id: String,
    pub number: String,
    #[serde(with = "iso")]
    pub issued_at: NaiveDateTime,
    pub total_cents: i32,
    pub currency: String,
    pub description: String,
}

const SUMMARY_COLUMNS: &str = r#""id", "number", "issuedAt", "totalCents", "currency", "description""#;

async fn find_by_purchase(p: &Platform, purchase_id: &str) -> Result<Option<Invoice>> {
    Ok(sqlx::query_as(&format!(r#"SELECT {INVOICE_COLUMNS} FROM "Invoice" WHERE "purchaseId" = $1"#)).bind(purchase_id).fetch_optional(&p.pool).await?)
}

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct Billable {
    user_id: String,
    status: String,
    kind: String,
    provider: String,
    amount_cents: i32,
    currency: String,
    quantity: i32,
    case_name: String,
    series_title: String,
    plan_name: Option<String>,
}

/// `issueInvoice`: the invoice of a fulfilled, paid purchase, issued once (calling it again returns the same invoice).
/// The number comes from a per-year counter incremented in the same transaction, so the sequence never skips. Free
/// openings (shards, subscription credits…) and zero-amount purchases have no invoice (`None`).
pub async fn issue_invoice(p: &Platform, purchase_id: &str) -> Result<Option<Invoice>> {
    if let Some(existing) = find_by_purchase(p, purchase_id).await? {
        return Ok(Some(existing));
    }
    match issue_tx(p, purchase_id).await {
        // Two requests issuing at the same moment: the other one won, return its invoice.
        Err(e) if e.is_unique_violation() => find_by_purchase(p, purchase_id).await,
        other => other,
    }
}

async fn issue_tx(p: &Platform, purchase_id: &str) -> Result<Option<Invoice>> {
    let mut tx = p.pool.begin().await?;
    let b: Billable = sqlx::query_as(
        r#"SELECT pu."userId", pu."status"::text AS "status", pu."kind"::text AS "kind", pu."provider", pu."amountCents", pu."currency", pu."quantity",
                  c."name" AS "caseName", s."title" AS "seriesTitle", pl."name" AS "planName"
           FROM "Purchase" pu JOIN "Case" c ON c."id" = pu."caseId" JOIN "Series" s ON s."id" = c."seriesId"
           LEFT JOIN "Subscription" sub ON sub."id" = pu."subscriptionId" LEFT JOIN "SubscriptionPlan" pl ON pl."id" = sub."planId"
           WHERE pu."id" = $1"#,
    )
    .bind(purchase_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| Error::internal(format!("No Purchase found: {purchase_id}")))?;
    if b.status != "FULFILLED" || FREE_PROVIDERS.contains(&b.provider.as_str()) || b.amount_cents <= 0 {
        return Ok(None);
    }
    let issued_at = p.now();
    let year = issued_at.year();
    let last: i32 = sqlx::query_scalar(
        r#"INSERT INTO "InvoiceCounter" ("year", "last") VALUES ($1, 1)
           ON CONFLICT ("year") DO UPDATE SET "last" = "InvoiceCounter"."last" + 1 RETURNING "last""#,
    )
    .bind(year)
    .fetch_one(&mut *tx)
    .await?;
    let rate = vat_rate_bps(p.settings.var("VAT_RATE_BPS"));
    let (net_cents, vat_cents) = split_vat(b.amount_cents, rate);
    let description = match (&b.kind[..], &b.plan_name) {
        ("SUBSCRIPTION", Some(plan)) => format!("{plan} · {} · {}", b.series_title, b.case_name),
        _ => format!("{} · {}", b.series_title, b.case_name),
    };
    // userId.slice(-8).toUpperCase()
    let chars: Vec<char> = b.user_id.chars().collect();
    let customer_ref: String = chars[chars.len().saturating_sub(8)..].iter().collect::<String>().to_uppercase();
    let invoice: Invoice = sqlx::query_as(&format!(
        r#"INSERT INTO "Invoice" ("id", "number", "year", "seq", "purchaseId", "userId", "issuedAt", "currency", "vatRateBps", "totalCents",
                                  "netCents", "vatCents", "description", "quantity", "paymentProvider", "customerRef", "seller")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING {INVOICE_COLUMNS}"#
    ))
    .bind(platform::db::new_id())
    .bind(format!("OC-{year}-{last:06}"))
    .bind(year)
    .bind(last)
    .bind(purchase_id)
    .bind(&b.user_id)
    .bind(issued_at)
    .bind(&b.currency)
    .bind(rate)
    .bind(b.amount_cents)
    .bind(net_cents)
    .bind(vat_cents)
    .bind(description)
    .bind(b.quantity)
    .bind(&b.provider)
    .bind(customer_ref)
    .bind(seller_now())
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(invoice))
}

/// `listInvoices`: a member's invoices, newest first.
pub async fn list_invoices(p: &Platform, user_id: &str) -> Result<Vec<InvoiceSummary>> {
    Ok(sqlx::query_as(&format!(r#"SELECT {SUMMARY_COLUMNS} FROM "Invoice" WHERE "userId" = $1 ORDER BY "issuedAt" DESC"#)).bind(user_id).fetch_all(&p.pool).await?)
}

/// `getInvoice`: an invoice of this member only.
pub async fn get_invoice(p: &Platform, user_id: &str, id: &str) -> Result<Option<Invoice>> {
    Ok(sqlx::query_as(&format!(r#"SELECT {INVOICE_COLUMNS} FROM "Invoice" WHERE "id" = $1 AND "userId" = $2"#)).bind(id).bind(user_id).fetch_optional(&p.pool).await?)
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct InvoiceQuery {
    pub q: Option<String>,
    pub from: Option<NaiveDateTime>,
    pub to: Option<NaiveDateTime>,
    pub min_cents: Option<i64>,
    pub max_cents: Option<i64>,
    /// "asc" or "desc" (default).
    pub order: Option<String>,
    pub page: Option<f64>,
    pub page_size: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoicePage {
    pub invoices: Vec<InvoiceSummary>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

/// `contains` + `mode: "insensitive"`: Prisma sends `ILIKE '%' || q || '%'` without escaping, so `%` and `_` in the
/// search text act as wildcards there too.
pub fn ilike_contains(q: &str) -> String {
    format!("%{q}%")
}

/// `searchInvoices`: paginated (5 to 100 per page, 10 by default), searchable by number or description, filterable by
/// date and amount.
pub async fn search_invoices(p: &Platform, user_id: &str, query: &InvoiceQuery) -> Result<InvoicePage> {
    let page_size = query.page_size.unwrap_or(10.0).floor().clamp(5.0, 100.0) as i64;
    let page = query.page.unwrap_or(1.0).floor().max(1.0) as i64;
    let q = query.q.as_deref().map(platform::text::js_trim).filter(|q| !q.is_empty());
    let filter = r#"WHERE "userId" = $1
        AND ($2::text IS NULL OR "number" ILIKE $2 OR "description" ILIKE $2)
        AND ($3::timestamp IS NULL OR "issuedAt" >= $3) AND ($4::timestamp IS NULL OR "issuedAt" <= $4)
        AND ($5::bigint IS NULL OR "totalCents" >= $5) AND ($6::bigint IS NULL OR "totalCents" <= $6)"#;
    let pattern = q.map(ilike_contains);
    let total: i64 = sqlx::query_scalar(&format!(r#"SELECT count(*) FROM "Invoice" {filter}"#))
        .bind(user_id)
        .bind(&pattern)
        .bind(query.from)
        .bind(query.to)
        .bind(query.min_cents)
        .bind(query.max_cents)
        .fetch_one(&p.pool)
        .await?;
    let order = if query.order.as_deref() == Some("asc") { "ASC" } else { "DESC" };
    let invoices = sqlx::query_as(&format!(r#"SELECT {SUMMARY_COLUMNS} FROM "Invoice" {filter} ORDER BY "issuedAt" {order} OFFSET $7 LIMIT $8"#))
        .bind(user_id)
        .bind(&pattern)
        .bind(query.from)
        .bind(query.to)
        .bind(query.min_cents)
        .bind(query.max_cents)
        .bind((page - 1) * page_size)
        .bind(page_size)
        .fetch_all(&p.pool)
        .await?;
    Ok(InvoicePage { invoices, total, page, page_size })
}
