import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { createDemoSeries } from "./demo";
import { prisma } from "./db";
import * as mail from "./mail";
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
  return p;
};

describe("purchase receipt", () => {
  it("emails the receipt once, even when the webhook is replayed", async () => {
    const p = await buy(10);
    await confirmPayment(p.id, `ref_${p.id}`);
    await sendReceipt(p.id);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const m = sendMail.mock.calls[0][0];
    expect(m.to).toBe("r@test.local");
    expect(m.subject).toContain(p.id.slice(-10).toUpperCase());
    expect(m.text).toContain("Quantity: 10");
    expect(m.text).toMatch(/right of withdrawal/);
  });

  it("is written in the user's language", async () => {
    await prisma.user.update({ where: { id: userId }, data: { locale: "fr" } });
    await buy();
    expect(sendMail.mock.calls[0][0].text).toContain("droit de rétractation");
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
