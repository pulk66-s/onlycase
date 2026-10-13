import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { createDemoSeries } from "./demo";
import { confirmPayment, createPurchase } from "./purchases";
import { acceptCurrentTerms, exportUserData, getHistory, getProfile, MAX_WEEKLY_LIMIT_CENTS, selfExclude, setWeeklyLimit, waiveWithdrawal } from "./profile";
import { craftCase } from "./craft";
import { prisma } from "./db";
import { setClientSeed } from "./seeds";
import { createUser } from "./users";

let userId: string;

beforeEach(async () => {
  await resetDb();
  await createDemoSeries();
  userId = (await createUser({ email: "p@test.local", username: "p", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date(), weeklySpendLimitCents: 5000 })).id;
  await setClientSeed(userId, "profile-seed");
});

async function open(quantity: 1 | 10) {
  const p = await createPurchase({ userId, caseSlug: "golden-hour", quantity, idempotencyKey: randomUUID(), provider: "mock" });
  await confirmPayment(p.id, `ref_${p.id}`);
}

describe("profile", () => {
  it("self-exclusion blocks purchases and crafts, and can be extended but not shortened", async () => {
    const r = await selfExclude(userId, 30);
    expect(r.selfExcludedUntil.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    expect((await getProfile(userId)).selfExcludedUntil).not.toBeNull();
    await expect(open(1)).rejects.toMatchObject({ code: "SELF_EXCLUDED" });
    await expect(craftCase(userId, "golden-hour", randomUUID())).rejects.toMatchObject({ code: "SELF_EXCLUDED" });
    await expect(selfExclude(userId, 7)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(selfExclude(userId, 12)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await selfExclude(userId, 90);
    // Once the date has passed, playing is possible again.
    await prisma.user.update({ where: { id: userId }, data: { selfExcludedUntil: new Date(Date.now() - 1000) } });
    expect((await getProfile(userId)).selfExcludedUntil).toBeNull();
    await expect(open(1)).resolves.toBeUndefined();
  });

  it("refuses a purchase until the withdrawal waiver is given", async () => {
    await prisma.user.update({ where: { id: userId }, data: { withdrawalWaivedAt: null } });
    const buy = () => createPurchase({ userId, caseSlug: "golden-hour", quantity: 1, idempotencyKey: randomUUID(), provider: "mock" });
    await expect(buy()).rejects.toMatchObject({ code: "WITHDRAWAL_WAIVER_REQUIRED" });
    await waiveWithdrawal(userId);
    await expect(buy()).resolves.toBeTruthy();
  });

  it("asks for the terms again until the current version is accepted", async () => {
    expect((await getProfile(userId)).termsOutdated).toBe(true);
    await acceptCurrentTerms(userId);
    expect((await getProfile(userId)).termsOutdated).toBe(false);
  });

  it("aggregates statistics and history", async () => {
    await open(10);
    const p = await getProfile(userId);
    expect(p.stats.openings).toBe(10);
    expect(p.stats.purchases).toBe(1);
    expect(p.stats.totalSpentCents).toBe(2690);
    expect(p.stats.countsByLevel.reduce((a, b) => a + b, 0)).toBe(10);
    expect((await getHistory(userId)).length).toBe(10);
  });

  it("the limit goes down at once, goes up only after the delay, and stays capped", async () => {
    await setWeeklyLimit(userId, 2000);
    expect((await getProfile(userId)).weeklySpendLimitCents).toBe(2000);
    // A raise is scheduled, not applied.
    const raised = await setWeeklyLimit(userId, 3000);
    expect(raised.pendingLimit?.cents).toBe(3000);
    expect((await getProfile(userId)).weeklySpendLimitCents).toBe(2000);
    expect((await getProfile(userId)).pendingLimit?.cents).toBe(3000);
    // Once the delay has passed it applies by itself.
    await prisma.user.update({ where: { id: userId }, data: { pendingLimitAt: new Date(Date.now() - 1000) } });
    expect((await getProfile(userId)).weeklySpendLimitCents).toBe(3000);
    expect((await getProfile(userId)).pendingLimit).toBeNull();
    // Lowering is immediate and cancels a pending raise.
    await setWeeklyLimit(userId, 3500);
    await setWeeklyLimit(userId, 100);
    expect((await getProfile(userId)).pendingLimit).toBeNull();
    await setWeeklyLimit(userId, 0);
    await expect(open(1)).rejects.toMatchObject({ code: "SPEND_LIMIT_REACHED" });
    await prisma.user.update({ where: { id: userId }, data: { weeklySpendLimitCents: null } });
    await expect(setWeeklyLimit(userId, MAX_WEEKLY_LIMIT_CENTS + 1)).rejects.toMatchObject({ code: "INVALID_LIMIT" });
    await setWeeklyLimit(userId, MAX_WEEKLY_LIMIT_CENTS);
  });

  it("exports the user's data only", async () => {
    const other = await createUser({ email: "o@test.local", username: "o", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() });
    await open(1);
    const data = await exportUserData(userId);
    expect(data.user.email).toBe("p@test.local");
    expect(data.openings.length).toBe(1);
    expect((await exportUserData(other.id)).openings.length).toBe(0);
  });
});
