import type { Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import type { Invoice } from "@/generated/prisma/client";
import type { SellerSnapshot } from "./invoices";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Printable invoice page (the browser's "Save as PDF" makes the PDF). Self-contained: inline styles only, no script.
 * All text goes through the dictionary; amounts and dates follow the reader's locale.
 */
export function invoiceHtml(inv: Invoice, locale: Locale) {
  const t = translator(locale);
  const seller = inv.seller as SellerSnapshot;
  const money = (c: number) => new Intl.NumberFormat(locale, { style: "currency", currency: inv.currency }).format(c / 100);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(inv.issuedAt);
  const rate = `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(inv.vatRateBps / 100)} %`;
  const incomplete = Object.values(seller).some((v) => v.includes("["));
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(t("Invoice {number}", { number: inv.number }))}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;color:#111;background:#f4f4f5;margin:0;padding:24px}
.sheet{max-width:760px;margin:0 auto;background:#fff;padding:40px;border-radius:8px}
h1{font-size:22px;margin:0 0 4px} .muted{color:#555} .row{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap;margin:24px 0}
table{width:100%;border-collapse:collapse;margin:24px 0} th,td{padding:8px 6px;border-bottom:1px solid #ddd;text-align:left} th:last-child,td:last-child,th:nth-child(2),td:nth-child(2){text-align:right}
tfoot td{border:0;padding:4px 6px} .total td{font-weight:700;border-top:2px solid #111}
.draft{background:#fff3cd;padding:8px 12px;border-radius:6px;margin-bottom:16px} .small{font-size:12px;color:#555}
button{font:inherit;padding:8px 14px;margin-bottom:16px;cursor:pointer}
@media print{body{background:#fff;padding:0}.sheet{padding:0}button,.draft{display:none}}
</style></head><body><div class="sheet">
<button onclick="window.print()">${esc(t("Print / save as PDF"))}</button>
${incomplete ? `<p class="draft">${esc(t("Draft invoice: the seller details are not filled in yet."))}</p>` : ""}
<h1>${esc(t("Invoice"))} ${esc(inv.number)}</h1>
<p class="muted">${esc(t("Date: {date}", { date }))}</p>
<div class="row">
<div><b>${esc(t("Seller"))}</b><br>${esc(seller.name)}<br>${esc(seller.form)} · ${esc(t("Capital: {capital}", { capital: seller.capital }))}<br>${esc(seller.address)}<br>${esc(seller.registration)}<br>${esc(t("VAT number: {vat}", { vat: seller.vat }))}<br>${esc(seller.email)}</div>
<div><b>${esc(t("Customer"))}</b><br>${esc(t("Customer reference: {ref}", { ref: inv.customerRef }))}</div>
</div>
<table><thead><tr><th>${esc(t("Invoice line description"))}</th><th>${esc(t("Qty"))}</th><th>${esc(t("Amount excl. VAT"))}</th></tr></thead>
<tbody><tr><td>${esc(inv.description)}</td><td>${inv.quantity}</td><td>${esc(money(inv.netCents))}</td></tr></tbody>
<tfoot>
<tr><td colspan="2">${esc(t("Total excl. VAT"))}</td><td>${esc(money(inv.netCents))}</td></tr>
<tr><td colspan="2">${esc(t("VAT ({rate})", { rate }))}</td><td>${esc(money(inv.vatCents))}</td></tr>
<tr class="total"><td colspan="2">${esc(t("Total incl. VAT"))}</td><td>${esc(money(inv.totalCents))}</td></tr>
</tfoot></table>
<p>${esc(t("Paid by {provider}. Nothing left to pay.", { provider: inv.paymentProvider }))}</p>
<p class="small">${esc(t("Digital content delivered on payment. As requested by the customer, the right of withdrawal does not apply once delivery has started (art. L.221-28 13° of the French Consumer Code)."))}</p>
</div></body></html>`;
}
