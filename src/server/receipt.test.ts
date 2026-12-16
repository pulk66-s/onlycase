import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { settleBackground } from "./background";
import { createDemoSeries } from "./demo";
import { prisma } from "./db";
import * as mail from "./mail";
import { invoiceHtml } from "./invoice-html";
import { getInvoice, issueInvoice, listInvoices, searchInvoices } from "./invoices";
import { confirmPayment, createPurchase, sendReceipt } from "./purchases";
import { setClientSeed } from "./seeds";
import { createUser } from "./users";

const sendMail = vi.spyOn(mail, "sendMail").mockResolvedValue(undefined);
let userId: string;

beforeEach(async () => {
  sendMail.mockClear();
  await resetDb();
  await createDemoSeries();
  userId = (await createUser({ email: "r@test.local", username: "r", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  await setClientSeed(userId, "receipt-seed");
});

const buy = async (quantity: 1 | 10 = 1) => {
  const p = await createPurchase({ userId, caseSlug: "golden-hour", quantity, idempotencyKey: randomUUID(), provider: "mock" });
  await confirmPayment(p.id, `ref_${p.id}`);
  await settleBackground(); // the invoice and the receipt leave after the answer
  return p;
};

describe("purchase receipt", () => {
  it("emails the receipt once, even when the webhook is replayed", async () => {
    const p = await buy(10);
    await confirmPayment(p.id, `ref_${p.id}`);
    await settleBackground();
    await sendReceipt(p.id);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const m = sendMail.mock.calls[0][0];
    expect(m.to).toBe("r@test.local");
    expect(m.subject).toMatch(/OC-\d{4}-000001/);
    expect(m.text).toMatch(/Total excl\. VAT: .*\n.*VAT \(20 %\)/);
    expect(m.text).toContain("Quantity: 10");
    expect(m.text).toMatch(/right of withdrawal/);
  });

  it("is written in the user's language", async () => {
    await prisma.user.update({ where: { id: userId }, data: { locale: "fr" } });
    await buy();
    expect(sendMail.mock.calls[0][0].text).toContain("droit de rétractation");
    expect(sendMail.mock.calls[0][0].text).toContain("Total HT");
  });

  it("is sent again if the mail server failed the first time", async () => {
    sendMail.mockRejectedValueOnce(new Error("smtp down"));
    const p = await buy();
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect((await prisma.purchase.findUniqueOrThrow({ where: { id: p.id } })).receiptSentAt).toBeNull();
    await sendReceipt(p.id);
    expect(sendMail).toHaveBeenCalledTimes(2);
  });
});

describe("invoices", () => {
  it("numbers invoices without gaps, splits the VAT, and issues one per purchase", async () => {
    const a = await buy();
    const b = await buy(10);
    const [ia, ib] = await Promise.all([a, b].map((p) => issueInvoice(p.id)));
    expect([ia!.number, ib!.number]).toEqual([`OC-${new Date().getUTCFullYear()}-000001`, `OC-${new Date().getUTCFullYear()}-000002`]);
    expect(ia!.netCents + ia!.vatCents).toBe(ia!.totalCents);
    expect(ia!.vatRateBps).toBe(2000);
    expect((await issueInvoice(a.id))!.id).toBe(ia!.id);
    expect(await prisma.invoice.count()).toBe(2);
    expect((await listInvoices(userId)).map((i) => i.number)).toEqual([ib!.number, ia!.number]);

    const page = await searchInvoices(userId, { pageSize: 5, order: "asc" });
    expect(page.total).toBe(2);
    expect(page.invoices.map((i) => i.number)).toEqual([ia!.number, ib!.number]);
    expect((await searchInvoices(userId, { q: ib!.number.toLowerCase() })).total).toBe(1);
    expect((await searchInvoices(userId, { minCents: ib!.totalCents })).invoices.map((i) => i.number)).toEqual([ib!.number]);
    expect((await searchInvoices(userId, { q: "no-such-thing" })).total).toBe(0);
  });

  it("is private to its customer and escapes what it prints", async () => {
    const p = await buy();
    const inv = (await issueInvoice(p.id))!;
    const other = (await createUser({ email: "o@test.local", username: "o" })).id;
    expect(await getInvoice(other, inv.id)).toBeNull();
    const html = invoiceHtml({ ...inv, description: "<script>alert(1)</script>" }, "fr");
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("Total TTC");
    expect(html).toContain(inv.number);
  });
});
