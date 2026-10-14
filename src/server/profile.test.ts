import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { createDemoSeries } from "./demo";
import { confirmPayment, createPurchase } from "./purchases";
import { acceptCurrentTerms, changePassword, changeUsername, exportUserData, getHistory, searchHistory, getProfile, MAX_WEEKLY_LIMIT_CENTS, selfExclude, setWeeklyLimit, waiveWithdrawal } from "./profile";
import { craftCase } from "./craft";
import { prisma } from "./db";
import { setClientSeed } from "./seeds";
import { createUser } from "./users";
import { hashPassword, verifyPassword } from "./password";
import { createSession } from "./session";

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

describe("account settings and paginated lists", () => {
  it("paginates and filters the history", async () => {
    await open(10);
    await open(1);
    const all = await searchHistory(userId, { pageSize: 5 });
    expect(all.total).toBe(11);
    expect(all.openings.length).toBe(5);
    expect((await searchHistory(userId, { pageSize: 5, page: 3 })).openings.length).toBe(1);
    expect((await searchHistory(userId, { bundle: true })).total).toBe(10);
    expect((await searchHistory(userId, { q: "zzz-no-match" })).total).toBe(0);
    const first = all.openings[0];
    expect((await searchHistory(userId, { q: `#${first.photo.number}` })).total).toBeGreaterThan(0);
    expect((await searchHistory(userId, { from: new Date(Date.now() + 86_400_000) })).total).toBe(0);
  });

  it("changes the username (format and uniqueness checked)", async () => {
    await createUser({ email: "o@test.local", username: "taken" });
    await expect(changeUsername(userId, "taken")).rejects.toMatchObject({ code: "USERNAME_TAKEN" });
    await expect(changeUsername(userId, "no spaces")).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await changeUsername(userId, "fresh_name");
    expect((await getProfile(userId)).username).toBe("fresh_name");
  });

  it("changes the password only with the current one and revokes sessions", async () => {
    await prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword("old-password-123") } });
    await expect(changePassword(userId, { current: "wrong", password: "new-password-456" })).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await expect(changePassword(userId, { current: "old-password-123", password: "short" })).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    await createSession(userId);
    await changePassword(userId, { current: "old-password-123", password: "new-password-456" });
    expect(await prisma.session.count({ where: { userId } })).toBe(0);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await verifyPassword("new-password-456", u.passwordHash)).toBe(true);
  });
});
