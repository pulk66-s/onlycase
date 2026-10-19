//! Printable invoice page (`src/server/invoice-html.ts`): the browser's "Save as PDF" makes the PDF. Self-contained,
//! inline styles only, no script beyond the print button. Text goes through the dictionary; amounts and dates follow
//! the reader's language.

use chrono::{NaiveDate, TimeZone};
use platform::i18n::translate;
use platform::{vars, Locale, Vars};

use crate::format::{hundredths, long_date, money};
use crate::invoices::Invoice;

/// `esc`: `& < > " '` as HTML entities.
pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

fn seller_field(inv: &Invoice, key: &str) -> String {
    inv.seller.get(key).and_then(|v| v.as_str()).unwrap_or("").to_string()
}

/// The page, with the issue date shown in the server's local time zone (like `Intl.DateTimeFormat` in Node).
pub fn invoice_html(inv: &Invoice, locale: Locale) -> String {
    invoice_html_in(inv, locale, &chrono::Local)
}

/// The page, with the issue date shown in `tz`.
pub fn invoice_html_in<Tz: TimeZone>(inv: &Invoice, locale: Locale, tz: &Tz) -> String {
    let day: NaiveDate = tz.from_utc_datetime(&inv.issued_at).date_naive();
    render(inv, locale, day)
}

fn render(inv: &Invoice, locale: Locale, day: NaiveDate) -> String {
    let t = |key: &str, v: Vars| esc(&translate(locale, key, &v));
    let m = |c: i32| esc(&money(i64::from(c), &inv.currency, locale));
    let date = long_date(day, locale);
    let rate = format!("{} %", hundredths(i64::from(inv.vat_rate_bps), locale));
    let seller: Vec<String> = ["name", "form", "capital", "registration", "vat", "address", "email"].iter().map(|k| seller_field(inv, k)).collect();
    let incomplete = inv.seller.as_object().is_some_and(|o| o.values().any(|v| v.as_str().is_some_and(|s| s.contains('['))));
    let [name, form, capital, registration, vat, address, email] = &seller[..] else { unreachable!() };
    let draft = if incomplete { format!("<p class=\"draft\">{}</p>", t("Draft invoice: the seller details are not filled in yet.", Vars::new())) } else { String::new() };
    format!(
        r#"<!doctype html>
<html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title>
<style>
body{{font:14px/1.5 system-ui,sans-serif;color:#111;background:#f4f4f5;margin:0;padding:24px}}
.sheet{{max-width:760px;margin:0 auto;background:#fff;padding:40px;border-radius:8px}}
h1{{font-size:22px;margin:0 0 4px}} .muted{{color:#555}} .row{{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap;margin:24px 0}}
table{{width:100%;border-collapse:collapse;margin:24px 0}} th,td{{padding:8px 6px;border-bottom:1px solid #ddd;text-align:left}} th:last-child,td:last-child,th:nth-child(2),td:nth-child(2){{text-align:right}}
tfoot td{{border:0;padding:4px 6px}} .total td{{font-weight:700;border-top:2px solid #111}}
.draft{{background:#fff3cd;padding:8px 12px;border-radius:6px;margin-bottom:16px}} .small{{font-size:12px;color:#555}}
button{{font:inherit;padding:8px 14px;margin-bottom:16px;cursor:pointer}}
@media print{{body{{background:#fff;padding:0}}.sheet{{padding:0}}button,.draft{{display:none}}}}
</style></head><body><div class="sheet">
<button onclick="window.print()">{print}</button>
{draft}
<h1>{invoice} {number}</h1>
<p class="muted">{date_line}</p>
<div class="row">
<div><b>{seller_title}</b><br>{name}<br>{form} · {capital_line}<br>{address}<br>{registration}<br>{vat_line}<br>{email}</div>
<div><b>{customer}</b><br>{customer_ref}</div>
</div>
<table><thead><tr><th>{desc_title}</th><th>{qty_title}</th><th>{net_title}</th></tr></thead>
<tbody><tr><td>{description}</td><td>{quantity}</td><td>{net}</td></tr></tbody>
<tfoot>
<tr><td colspan="2">{total_net_title}</td><td>{net}</td></tr>
<tr><td colspan="2">{vat_title}</td><td>{vat_amount}</td></tr>
<tr class="total"><td colspan="2">{total_title}</td><td>{total}</td></tr>
</tfoot></table>
<p>{paid}</p>
<p class="small">{withdrawal}</p>
</div></body></html>"#,
        lang = locale.as_str(),
        title = t("Invoice {number}", vars! { "number" => &inv.number }),
        print = t("Print / save as PDF", Vars::new()),
        invoice = t("Invoice", Vars::new()),
        number = esc(&inv.number),
        date_line = t("Date: {date}", vars! { "date" => &date }),
        seller_title = t("Seller", Vars::new()),
        name = esc(name),
        form = esc(form),
        capital_line = t("Capital: {capital}", vars! { "capital" => capital }),
        address = esc(address),
        registration = esc(registration),
        vat_line = t("VAT number: {vat}", vars! { "vat" => vat }),
        email = esc(email),
        customer = t("Customer", Vars::new()),
        customer_ref = t("Customer reference: {ref}", vars! { "ref" => &inv.customer_ref }),
        desc_title = t("Invoice line description", Vars::new()),
        qty_title = t("Qty", Vars::new()),
        net_title = t("Amount excl. VAT", Vars::new()),
        description = esc(&inv.description),
        quantity = inv.quantity,
        net = m(inv.net_cents),
        total_net_title = t("Total excl. VAT", Vars::new()),
        vat_title = t("VAT ({rate})", vars! { "rate" => &rate }),
        vat_amount = m(inv.vat_cents),
        total_title = t("Total incl. VAT", Vars::new()),
        total = m(inv.total_cents),
        paid = t("Paid by {provider}. Nothing left to pay.", vars! { "provider" => &inv.payment_provider }),
        withdrawal = t(
            "Digital content delivered on payment. As requested by the customer, the right of withdrawal does not apply once delivery has started (art. L.221-28 13° of the French Consumer Code).",
            Vars::new()
        ),
    )
}
