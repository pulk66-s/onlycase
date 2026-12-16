import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { settleBackground } from "@/server/background";
import { spendAlertLevel } from "@/lib/spend-alert";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import * as mail from "./mail";
import { confirmPayment, createPurchase } from "./purchases";
import { setClientSeed } from "./seeds";
import { checkSpendAlert } from "./spend-alerts";
import { createUser } from "./users";

const sendMail = vi.spyOn(mail, "sendMail").mockResolvedValue(undefined);
let userId: string;

beforeEach(async () => {
  sendMail.mockClear();
  await resetDb();
  await createDemoSeries();
  userId = (await createUser({ email: "a@test.local", username: "a", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() })).id;
  await setClientSeed(userId, "alert-seed");
});

const buy = async () => {
  const p = await createPurchase({ userId, caseSlug: "golden-hour", quantity: 1, idempotencyKey: randomUUID(), provider: "mock" });
  await confirmPayment(p.id, `ref_${p.id}`);
  await settleBackground(); // the spending alert is checked after the answer
  return p;
};
const alerts = () => sendMail.mock.calls.map((c) => c[0]).filter((m) => m.subject.includes("Spending alert"));

describe("spendAlertLevel", () => {
  it("warns at 80 % of the limit, then when it is reached", () => {
    expect(spendAlertLevel(700, 1000)).toBeNull();
    expect(spendAlertLevel(800, 1000)).toBe("NEAR_LIMIT");
    expect(spendAlertLevel(1000, 1000)).toBe("LIMIT_REACHED");
  });
  it("warns about high spending without a limit, and ignores a paused account", () => {
    expect(spendAlertLevel(9_999, null)).toBeNull();
    expect(spendAlertLevel(10_000, null)).toBe("HIGH_SPEND");
    expect(spendAlertLevel(0, 0)).toBeNull();
  });
});

describe("checkSpendAlert", () => {
  it("emails once per level and week, and not when alerts are off", async () => {
    const price = (await prisma.case.findFirstOrThrow({ where: { slug: "golden-hour" } })).priceCents;
    await prisma.user.update({ where: { id: userId }, data: { weeklySpendLimitCents: price * 2 } });
    await buy(); // 50 %
    expect(alerts()).toHaveLength(0);
    await buy(); // 100 %
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].text).toContain("reached");
    await checkSpendAlert(userId); // same level again within the week
    expect(alerts()).toHaveLength(1);

    await prisma.spendAlert.deleteMany();
    await prisma.user.update({ where: { id: userId }, data: { spendAlertEmails: false } });
    await checkSpendAlert(userId);
    expect(alerts()).toHaveLength(1);
  });
});
