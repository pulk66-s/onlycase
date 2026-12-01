/**
 * Golden vectors for the Rust economy crate (invoices, VAT, creator revenue share, spending alerts, consolidated odds), computed by the
 * TypeScript code itself. Run from the repository root, in UTC like the services:
 *   TZ=UTC npx tsx rust/tools/economy-golden.ts
 * It rewrites rust/crates/economy/tests/golden/economy.json.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Invoice } from "../../src/generated/prisma/client";
import { DEFAULT_DRAW_CONFIG, type DrawConfig } from "../../src/lib/draw/config";
import { spendAlertLevel } from "../../src/lib/spend-alert";
import { creatorShareCents, pspFeeBps, pspFeeCents, pspFeeFixedCents } from "../../src/lib/revenue-share";
import { splitVat, vatRateBps } from "../../src/lib/vat";
import { COMPANY } from "../../src/lib/legal/company";
import { invoiceHtml } from "../../src/server/invoice-html";
import { consolidated } from "../../src/server/stats";

const money = (locale: string, cents: number) => new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(cents / 100);
const rate = (locale: string, bps: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(bps / 100);
const date = (locale: string, iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(iso));

const formats = [];
for (const locale of ["en", "fr"]) {
  for (const cents of [0, 1, 9, 10, 99, 100, 299, 416, 2690, 99_999, 100_000, 123_456, 1_234_567_89]) formats.push({ kind: "money", locale, value: cents, out: money(locale, cents) });
  for (const bps of [0, 5, 50, 550, 1000, 1999, 2000, 2050, 3000]) formats.push({ kind: "rate", locale, value: bps, out: rate(locale, bps) });
  for (const iso of ["2026-01-01T00:00:00.000Z", "2026-02-28T12:00:00.000Z", "2026-03-09T08:00:00.000Z", "2026-05-31T23:59:59.999Z", "2026-07-14T10:00:00.000Z", "2026-08-15T10:00:00.000Z", "2026-10-18T09:30:00.000Z", "2026-12-25T18:00:00.000Z", "2027-04-01T00:00:00.000Z", "2026-06-01T00:00:00.000Z", "2026-09-30T00:00:00.000Z", "2026-11-11T00:00:00.000Z"]) {
    formats.push({ kind: "date", locale, value: iso, out: date(locale, iso) });
  }
}

const vat = [];
for (const rateBps of [0, 550, 1000, 2000, 2100, 3000]) for (const total of [1, 2, 3, 99, 100, 299, 499, 1200, 2690, 9999, 100_000, 123_457]) vat.push({ total, rateBps, ...splitVat(total, rateBps) });
const vatEnv = [undefined, "", "550", " 550 ", "5.0", "5.5", "0", "3000", "3001", "-1", "abc", "0x10", "1e3", "2000"].map((env) => ({ env: env ?? null, bps: vatRateBps(env) }));

const share = [];
for (const cfg of [{ vatRateBps: 2000, pspFeeFixedCents: 0, pspFeeBps: 0 }, { vatRateBps: 550, pspFeeFixedCents: 0, pspFeeBps: 0 }, { vatRateBps: 2000, pspFeeFixedCents: 25, pspFeeBps: 140 }, { vatRateBps: 0, pspFeeFixedCents: 1000, pspFeeBps: 2000 }]) {
  for (const amountCents of [-1, 0, 1, 10, 99, 100, 299, 450, 499, 2690, 9000, 123_457]) {
    for (const netCents of [null, Math.floor(amountCents / 2)]) {
      for (const bps of [0, 1, 7000, 8000, 10_000]) share.push({ amountCents, netCents, bps, cfg, fee: pspFeeCents(amountCents, cfg), share: creatorShareCents({ amountCents, netCents }, bps, cfg) });
    }
  }
}
const feeEnv = [undefined, "", "0", "25", " 25 ", "5.0", "2.5", "-1", "abc", "0x10", "1e3", "1000", "1001", "2000", "2001"].map((env) => ({ env: env ?? null, fixed: pspFeeFixedCents(env), bps: pspFeeBps(env) }));

const spend = [];
for (const limit of [null, 0, -5, 1000, 10_000]) for (const spent of [0, 799, 800, 999, 1000, 1001, 7999, 8000, 9999, 10_000, 20_000]) spend.push({ spent, limit, level: spendAlertLevel(spent, limit) });

const seller = { name: COMPANY.legalName, form: COMPANY.form, capital: COMPANY.capital, registration: COMPANY.registration, vat: COMPANY.vat, address: COMPANY.address, email: COMPANY.email };
const complete = { name: "OnlyCase SAS", form: "SAS", capital: "1 000 €", registration: "RCS Paris 123 456 789", vat: "FR12345678901", address: "1 rue de Paris, 75001 Paris", email: "contact@onlycase.fr" };
const base: Invoice = {
  id: "inv1", number: "OC-2026-000042", year: 2026, seq: 42, purchaseId: "p1", userId: "u1", issuedAt: new Date("2026-10-18T09:30:00.000Z"),
  currency: "EUR", vatRateBps: 2000, totalCents: 2690, netCents: 2242, vatCents: 448, description: "Golden Hour · Case Golden Hour",
  quantity: 10, paymentProvider: "mock", customerRef: "ABCD1234", seller,
};
const invoices = [
  { ...base },
  { ...base, seller: complete, vatRateBps: 550, totalCents: 299, netCents: 283, vatCents: 16, quantity: 1, issuedAt: new Date("2026-01-05T00:00:00.000Z") },
  { ...base, description: `<script>alert("x")</script> & 'quotes'`, customerRef: "<B&B>", paymentProvider: "<mock>", seller: { ...complete, name: "A & B <Ltd>" } },
  { ...base, totalCents: 123_456_78, netCents: 102_880_65, vatCents: 20_576_13 },
];
const html = [];
for (const locale of ["en", "fr"] as const) for (const inv of invoices) html.push({ locale, invoice: { ...inv, issuedAt: inv.issuedAt.toISOString() }, html: invoiceHtml(inv, locale) });

const configs: Record<string, DrawConfig> = {
  default: DEFAULT_DRAW_CONFIG,
  three: { rates: [0.7, 0.2, 0.1], pity: { softStart: 40, softStep: 0.1, hard: 50, rareEvery: 8, rareFrom: 1 } },
  noPity: { rates: [0.8, 0.2], pity: { softStart: 40, softStep: 0.1, hard: 1_000_000, rareEvery: 1_000_000, rareFrom: 1 } },
};
const consolidatedOut = Object.entries(configs).map(([name, cfg]) => ({ name, config: cfg, summary: consolidated(cfg) }));

const out = fileURLToPath(new URL("../crates/economy/tests/golden/economy.json", import.meta.url));
writeFileSync(out, JSON.stringify({ formats, vat, vatEnv, share, feeEnv, spend, html, consolidated: consolidatedOut }) + "\n");
console.log(`wrote ${out}: ${formats.length} formats, ${vat.length} VAT splits, ${share.length} creator shares, ${html.length} invoice pages`);
