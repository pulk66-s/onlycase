import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { resetDb } from "../../test/db";
import { addPhoto, createCase, createSeries, disableCreator, enableCreator, publishSeries } from "./creator";
import { prisma } from "./db";
import { resetFlagCache } from "./flags";
import * as mail from "./mail";
import { approveSeries } from "./moderation";
import { checkoutSubscription } from "./payments";
import { weeklySpendCents } from "./purchases";
import { setClientSeed } from "./seeds";
import {
  cancelSubscription, createPlan, deletePlan, listCreatorPlans, listMySubscriptions, listPublicPlans, openFromSubscription,
  renewDueSubscriptions, resumeSubscription, subscribe, updatePlan,
} from "./subscriptions";
import { createUser } from "./users";

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-test-")); });

const png = (n: number) => sharp({ create: { width: 60 + n, height: 80, channels: 3, background: { r: n * 20 % 255, g: 80, b: 160 } } }).png().toBuffer();
let creatorUserId: string, buyerId: string, caseId: string;

async function newUser(email: string, username: string, extra: { weeklySpendLimitCents?: number } = {}) {
  const u = await createUser({ email, username, ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date(), ...extra });
  await setClientSeed(u.id, `graine-${username}`);
  return u.id;
}

async function liveCase() {
  const s = await createSeries(creatorUserId, { title: "Sub series" });
  for (const [i, r] of (["COMMON", "COMMON", "UNCOMMON", "RARE", "LEGENDARY"] as const).entries()) {
    await addPhoto(creatorUserId, s.id, await png(i), { title: `P${i}`, rarity: r });
  }
  const kase = await createCase(creatorUserId, s.id, { name: "Main drop", priceCents: 299, bundlePriceCents: 2690 });
  await publishSeries(creatorUserId, s.id, true);
  const admin = await createUser({ email: "admin@test.local", username: "admin_x" });
  await approveSeries(admin.id, s.id);
  return kase.id;
}

const plan = (over: Partial<Parameters<typeof createPlan>[1]> = {}) =>
  createPlan(creatorUserId, { caseId, name: "Weekly fan", priceCents: 499, intervalDays: 7, casesPerInterval: 2, ...over });

async function subscribeAndPay(planId: string, uid = buyerId) {
  const period = await subscribe({ userId: uid, planId, idempotencyKey: randomUUID(), provider: "mock" });
  await checkoutSubscription(period);
  return prisma.subscription.findUniqueOrThrow({ where: { id: period.subscriptionId! } });
}

/** Moves the subscription's period into the past so that it is due for renewal. */
const expire = (id: string) => prisma.subscription.update({ where: { id }, data: { currentPeriodEnd: new Date(Date.now() - 1000) } });

beforeEach(async () => {
  await resetDb();
  creatorUserId = await newUser("c@test.local", "lea");
  await enableCreator(creatorUserId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
  buyerId = await newUser("b@test.local", "buyer");
  caseId = await liveCase();
});

describe("plans", () => {
  it("are created by the creator on their own drops, with bounded price, frequency and cases", async () => {
    const p = await plan();
    expect(p).toMatchObject({ priceCents: 499, intervalDays: 7, casesPerInterval: 2, active: true });
    await expect(plan({ priceCents: 10 })).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(plan({ intervalDays: 0 })).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(plan({ intervalDays: 91 })).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(plan({ casesPerInterval: 31 })).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(plan({ name: "x" })).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // Someone else's drop is not found.
    const other = await newUser("o@test.local", "other");
    await enableCreator(other, { handle: "other_x", displayName: "Other", acceptTerms: true });
    await expect(createPlan(other, { caseId, name: "Steal", priceCents: 499, intervalDays: 7, casesPerInterval: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("are limited to 5 open at the same time; several plans can coexist", async () => {
    for (let i = 0; i < 5; i++) await plan({ name: `Plan ${i}`, intervalDays: i + 1 });
    await expect(plan({ name: "Sixth" })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await listPublicPlans({ caseId })).toHaveLength(5);
  });

  it("can be edited without changing the terms of current subscribers, withdrawn, and deleted only without subscribers", async () => {
    const p = await plan();
    const sub = await subscribeAndPay(p.id);
    await updatePlan(creatorUserId, p.id, { priceCents: 999, casesPerInterval: 5 });
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ priceCents: 499, casesPerInterval: 2 });

    await expect(deletePlan(creatorUserId, p.id)).rejects.toMatchObject({ code: "SERIES_LOCKED" });
    await updatePlan(creatorUserId, p.id, { active: false });
    expect(await listPublicPlans({ caseId })).toHaveLength(0);

    const empty = await plan({ name: "Nobody" });
    await deletePlan(creatorUserId, empty.id);
    expect(await prisma.subscriptionPlan.count()).toBe(1);
  });

  it("report their subscribers and revenue to the creator", async () => {
    const p = await plan();
    await subscribeAndPay(p.id);
    const creator = await prisma.creator.findUniqueOrThrow({ where: { userId: creatorUserId } });
    const [row] = await listCreatorPlans(creator.id, creator.revenueShareBps);
    expect(row).toMatchObject({ subscribers: 1, grossCents: 499, creatorShareCents: 332 }); // 80 % of 4,16 € excl. VAT (was 3,99 €)
  });
});

describe("subscribing", () => {
  it("charges the first period, activates the subscription and credits its cases", async () => {
    const p = await plan();
    const sub = await subscribeAndPay(p.id);
    expect(sub).toMatchObject({ status: "ACTIVE", credits: 2, cancelAtPeriodEnd: false });
    expect(sub.currentPeriodEnd!.getTime() - sub.currentPeriodStart!.getTime()).toBe(7 * 86_400_000);

    const charge = await prisma.purchase.findFirstOrThrow({ where: { subscriptionId: sub.id, kind: "SUBSCRIPTION" } });
    expect(charge).toMatchObject({ status: "FULFILLED", amountCents: 499, quantity: 2 });
    // A billing period is a sale: invoice and spending limit.
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { purchaseId: charge.id } });
    expect(invoice.description).toContain("Weekly fan");
    expect(await weeklySpendCents(prisma, buyerId)).toBe(499);
    // No draw happened yet.
    expect(await prisma.opening.count()).toBe(0);
  });

  it("is idempotent and refuses a second active subscription to the same plan", async () => {
    const p = await plan();
    const key = randomUUID();
    const a = await subscribe({ userId: buyerId, planId: p.id, idempotencyKey: key, provider: "mock" });
    const b = await subscribe({ userId: buyerId, planId: p.id, idempotencyKey: key, provider: "mock" });
    expect(b.id).toBe(a.id);
    await checkoutSubscription(a);
    await checkoutSubscription(a); // replayed webhook: nothing more credited
    expect((await prisma.subscription.findFirstOrThrow()).credits).toBe(2);
    await expect(subscribe({ userId: buyerId, planId: p.id, idempotencyKey: randomUUID(), provider: "mock" })).rejects.toMatchObject({ code: "ALREADY_SUBSCRIBED" });
  });

  it("respects the spending limit, self-exclusion, the own-drop rule and withdrawn plans", async () => {
    const p = await plan();
    const poor = await newUser("p@test.local", "poor", { weeklySpendLimitCents: 300 });
    await expect(subscribe({ userId: poor, planId: p.id, idempotencyKey: randomUUID(), provider: "mock" })).rejects.toMatchObject({ code: "SPEND_LIMIT_REACHED" });

    await prisma.user.update({ where: { id: buyerId }, data: { selfExcludedUntil: new Date(Date.now() + 86_400_000) } });
    await expect(subscribe({ userId: buyerId, planId: p.id, idempotencyKey: randomUUID(), provider: "mock" })).rejects.toMatchObject({ code: "SELF_EXCLUDED" });

    await expect(subscribe({ userId: creatorUserId, planId: p.id, idempotencyKey: randomUUID(), provider: "mock" })).rejects.toMatchObject({ code: "OWN_CASE" });

    await updatePlan(creatorUserId, p.id, { active: false });
    const fan = await newUser("f@test.local", "fan");
    await expect(subscribe({ userId: fan, planId: p.id, idempotencyKey: randomUUID(), provider: "mock" })).rejects.toMatchObject({ code: "PLAN_UNAVAILABLE" });
  });
});

describe("opening credited cases", () => {
  it("draws like a normal opening, debits the credits and never lets them go negative", async () => {
    const sub = await subscribeAndPay((await plan()).id);
    const key = randomUUID();
    const r = await openFromSubscription(buyerId, sub.id, 1, key);
    expect(r.openings).toHaveLength(1);
    expect(r.credits).toBe(1);
    // Replay: same draw, no credit used.
    const again = await openFromSubscription(buyerId, sub.id, 1, key);
    expect(again.openings[0].photo.id).toBe(r.openings[0].photo.id);
    expect(again.credits).toBe(1);

    await expect(openFromSubscription(buyerId, sub.id, 2, randomUUID())).rejects.toMatchObject({ code: "NO_CREDITS" });
    await openFromSubscription(buyerId, sub.id, 1, randomUUID());
    await expect(openFromSubscription(buyerId, sub.id, 1, randomUUID())).rejects.toMatchObject({ code: "NO_CREDITS" });

    // Free openings: no invoice, not counted as spending.
    expect(await prisma.invoice.count()).toBe(1);
    expect(await weeklySpendCents(prisma, buyerId)).toBe(499);
    expect(await prisma.opening.count({ where: { userId: buyerId } })).toBe(2);
  });

  it("is reserved to the subscriber and blocked during self-exclusion", async () => {
    const sub = await subscribeAndPay((await plan()).id);
    const other = await newUser("o@test.local", "other");
    await expect(openFromSubscription(other, sub.id, 1, randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await prisma.user.update({ where: { id: buyerId }, data: { selfExcludedUntil: new Date(Date.now() + 86_400_000) } });
    await expect(openFromSubscription(buyerId, sub.id, 1, randomUUID())).rejects.toMatchObject({ code: "SELF_EXCLUDED" });
  });

  it("can open several credits at once", async () => {
    const sub = await subscribeAndPay((await plan({ casesPerInterval: 10 })).id);
    const r = await openFromSubscription(buyerId, sub.id, 10, randomUUID());
    expect(r.openings).toHaveLength(10);
    expect(r.credits).toBe(0);
  });
});

describe("renewals", () => {
  it("bill the next period once, following on from the previous one, and accumulate credits", async () => {
    const sub = await subscribeAndPay((await plan()).id);
    await expire(sub.id);
    const end = (await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).currentPeriodEnd!;

    const [a, b] = await Promise.all([renewDueSubscriptions(), renewDueSubscriptions()]);
    expect(a.renewed + b.renewed).toBe(1);
    const renewed = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(renewed).toMatchObject({ status: "ACTIVE", credits: 4 });
    expect(renewed.currentPeriodStart!.getTime()).toBe(end.getTime());
    expect(await prisma.purchase.count({ where: { subscriptionId: sub.id, kind: "SUBSCRIPTION", status: "FULFILLED" } })).toBe(2);
    expect(await prisma.invoice.count()).toBe(2);
  });

  it("do not bill missed periods after a long outage: the new period starts now", async () => {
    const sub = await subscribeAndPay((await plan({ intervalDays: 1 })).id);
    await prisma.subscription.update({ where: { id: sub.id }, data: { currentPeriodEnd: new Date(Date.now() - 5 * 86_400_000) } });
    await renewDueSubscriptions();
    const s = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(s.credits).toBe(4);
    expect(s.currentPeriodEnd!.getTime()).toBeGreaterThan(Date.now());
  });

  it("stop after a cancellation, which can be undone before the end of the period; credits stay usable", async () => {
    const sub = await subscribeAndPay((await plan()).id);
    await cancelSubscription(buyerId, sub.id);
    await resumeSubscription(buyerId, sub.id);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).cancelAtPeriodEnd).toBe(false);

    await cancelSubscription(buyerId, sub.id);
    await expire(sub.id);
    await renewDueSubscriptions();
    const ended = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    expect(ended).toMatchObject({ status: "ENDED", endReason: "CANCELED", credits: 2 });
    expect(await prisma.purchase.count({ where: { kind: "SUBSCRIPTION" } })).toBe(1);
    await openFromSubscription(buyerId, sub.id, 1, randomUUID());

    // Subscribing again reuses the subscription and keeps the remaining credit.
    const again = await subscribeAndPay(sub.planId);
    expect(again).toMatchObject({ id: sub.id, status: "ACTIVE", credits: 3 });
  });

  it("end instead of charging when the spending limit, a self-exclusion, a withdrawn plan or a disabled creator forbids it", async () => {
    const p = await plan();
    const sub = await subscribeAndPay(p.id);

    await prisma.user.update({ where: { id: buyerId }, data: { weeklySpendLimitCents: 600 } });
    await expire(sub.id);
    await renewDueSubscriptions();
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: "ENDED", endReason: "SPEND_LIMIT_REACHED" });

    const fan = await newUser("f@test.local", "fan");
    const s2 = await subscribeAndPay(p.id, fan);
    await prisma.user.update({ where: { id: fan }, data: { selfExcludedUntil: new Date(Date.now() + 86_400_000) } });
    await expire(s2.id);
    await renewDueSubscriptions();
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: s2.id } })).toMatchObject({ status: "ENDED", endReason: "SELF_EXCLUDED" });

    const fan2 = await newUser("g@test.local", "fan2");
    const s3 = await subscribeAndPay(p.id, fan2);
    await updatePlan(creatorUserId, p.id, { active: false });
    await expire(s3.id);
    await renewDueSubscriptions();
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: s3.id } })).toMatchObject({ status: "ENDED", endReason: "PLAN_WITHDRAWN" });

    await updatePlan(creatorUserId, p.id, { active: true });
    const fan3 = await newUser("h@test.local", "fan3");
    const s4 = await subscribeAndPay(p.id, fan3);
    await disableCreator(creatorUserId);
    await expire(s4.id);
    await renewDueSubscriptions();
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: s4.id } })).toMatchObject({ status: "ENDED" });
    // Only the first periods were ever charged.
    expect(await prisma.purchase.count({ where: { kind: "SUBSCRIPTION" } })).toBe(4);
  });

  it("happen when the member lists their subscriptions", async () => {
    const sub = await subscribeAndPay((await plan()).id);
    await expire(sub.id);
    const [mine] = await listMySubscriptions(buyerId);
    expect(mine).toMatchObject({ id: sub.id, status: "ACTIVE", credits: 4, plan: { name: "Weekly fan" }, case: { available: true } });
  });

  it("are paid from the test budget when TEST_BUDGET=1, and end when it runs out", async () => {
    process.env.TEST_BUDGET = "1";
    try {
      const p = await plan();
      await expect(subscribe({ userId: buyerId, planId: p.id, idempotencyKey: randomUUID(), provider: "mock" })).rejects.toMatchObject({ code: "TEST_BUDGET_INSUFFICIENT" });
      await prisma.user.update({ where: { id: buyerId }, data: { testBudgetCents: 600 } });
      const sub = await subscribeAndPay(p.id);
      expect((await prisma.user.findUniqueOrThrow({ where: { id: buyerId } })).testBudgetCents).toBe(101);
      await expire(sub.id);
      await renewDueSubscriptions();
      expect(await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: "ENDED", endReason: "PAYMENT_FAILED", credits: 2 });
    } finally {
      delete process.env.TEST_BUDGET;
    }
  });
});

describe("free plans", () => {
  it("can be offered at 0 €, but not at a price below the paid minimum", async () => {
    expect(await plan({ priceCents: 0 })).toMatchObject({ priceCents: 0 });
    await expect(plan({ name: "Cheap", priceCents: 50 })).rejects.toMatchObject({ code: "INVALID_PRICE" });
  });

  it("credit their cases without any payment, invoice, spending or waiver, and renew for free", async () => {
    process.env.TEST_BUDGET = "1"; // even with no play budget at all
    try {
      const p = await plan({ priceCents: 0, intervalDays: 7, casesPerInterval: 1 });
      const fresh = await createUser({ email: "f@test.local", username: "fresh", ageVerifiedAt: new Date() }); // no withdrawal waiver
      await setClientSeed(fresh.id, "graine-fresh");
      const sub = await subscribeAndPay(p.id, fresh.id);
      expect(sub).toMatchObject({ status: "ACTIVE", credits: 1 });
      const period = await prisma.purchase.findFirstOrThrow({ where: { subscriptionId: sub.id, kind: "SUBSCRIPTION" } });
      expect(period).toMatchObject({ status: "FULFILLED", amountCents: 0, provider: "free" });
      expect(await prisma.invoice.count()).toBe(0);

      await expire(sub.id);
      expect(await renewDueSubscriptions()).toEqual({ renewed: 1, ended: 0 });
      expect((await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).credits).toBe(2);

      const r = await openFromSubscription(fresh.id, sub.id, 2, randomUUID());
      expect(r.credits).toBe(0);
      expect(await prisma.invoice.count()).toBe(0);
    } finally {
      delete process.env.TEST_BUDGET;
    }
  });

  it("still stop on self-exclusion and require age verification", async () => {
    const p = await plan({ priceCents: 0 });
    const minor = await createUser({ email: "m@test.local", username: "minor" });
    await expect(subscribe({ userId: minor.id, planId: p.id, idempotencyKey: randomUUID(), provider: "mock" })).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
    const sub = await subscribeAndPay(p.id);
    await prisma.user.update({ where: { id: buyerId }, data: { selfExcludedUntil: new Date(Date.now() + 86_400_000) } });
    await expire(sub.id);
    await renewDueSubscriptions();
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: "ENDED", endReason: "SELF_EXCLUDED" });
  });
});

describe("end of subscription email", () => {
  let sendMail: MockInstance<typeof mail.sendMail>;
  beforeEach(() => { sendMail = vi.spyOn(mail, "sendMail").mockResolvedValue(undefined); });
  afterEach(() => { sendMail.mockRestore(); });
  const endedMails = () => sendMail.mock.calls.map((c) => c[0]).filter((m) => m.kind === "SUBSCRIPTION_ENDED");

  /** Subscribes a new member, lets `stop` break the renewal, renews, and returns the ending email(s) sent to that member. */
  async function endWith(username: string, stop: (ctx: { userId: string; subId: string; planId: string }) => Promise<unknown>, opts: { locale?: string } = {}) {
    const userId = await newUser(`${username}@test.local`, username);
    if (opts.locale) await prisma.user.update({ where: { id: userId }, data: { locale: opts.locale } });
    const p = await plan({ name: `Plan ${username}` });
    const sub = await subscribeAndPay(p.id, userId);
    await stop({ userId, subId: sub.id, planId: p.id });
    await expire(sub.id);
    await renewDueSubscriptions();
    const ended = await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } });
    return { ended, mails: endedMails().filter((m) => m.to === `${username}@test.local`) };
  }

  it("is sent once for every reason the member did not choose, with the reason and the credited cases", async () => {
    const cases: [string, string, (c: { userId: string; subId: string; planId: string }) => Promise<unknown>][] = [
      ["SPEND_LIMIT_REACHED", "weekly spending limit", ({ userId }) => prisma.user.update({ where: { id: userId }, data: { weeklySpendLimitCents: 600 } })],
      ["SELF_EXCLUDED", "self-exclusion", ({ userId }) => prisma.user.update({ where: { id: userId }, data: { selfExcludedUntil: new Date(Date.now() + 86_400_000) } })],
      ["PLAN_WITHDRAWN", "no longer offers", ({ planId }) => updatePlan(creatorUserId, planId, { active: false })],
      ["CASE_UNAVAILABLE", "no longer on sale", () => prisma.case.update({ where: { id: caseId }, data: { active: false } })],
      ["ACCOUNT_CLOSED", "can no longer make purchases", ({ userId }) => prisma.user.update({ where: { id: userId }, data: { bannedAt: new Date() } })],
    ];
    for (const [i, [reason, sentence, stop]] of cases.entries()) {
      const { ended, mails } = await endWith(`m${i}`, stop);
      expect(ended).toMatchObject({ status: "ENDED", endReason: reason, credits: 2 });
      expect(mails).toHaveLength(1);
      expect(mails[0].subject).toBe(`Your subscription “Plan m${i}” has ended`);
      expect(mails[0].text).toContain(sentence);
      expect(mails[0].text).toContain("2 cases left to open");
      await prisma.case.update({ where: { id: caseId }, data: { active: true } });
    }
    // Sending again (another sweep) does not happen: the subscription is no longer active.
    await renewDueSubscriptions();
    expect(endedMails()).toHaveLength(cases.length);
  });

  it("is sent when the renewal payment fails, in the member's language", async () => {
    try {
      // Subscribed before the test budget applies, which then cannot cover the renewal.
      const { ended, mails } = await endWith("fanfr", async () => { process.env.TEST_BUDGET = "1"; }, { locale: "fr" });
      expect(ended).toMatchObject({ status: "ENDED", endReason: "PAYMENT_FAILED" });
      expect(mails).toHaveLength(1);
      expect(mails[0].subject).toBe("Votre abonnement « Plan fanfr » est terminé");
      expect(mails[0].text).toContain("le paiement du renouvellement n'a pas abouti.");
      expect(mails[0].text).toContain("Les cases déjà créditées restent utilisables : 2 cases à ouvrir");
    } finally {
      delete process.env.TEST_BUDGET;
    }
  });

  it("is not sent when the member cancelled", async () => {
    const { ended, mails } = await endWith("quitter", ({ userId, subId }) => cancelSubscription(userId, subId));
    expect(ended).toMatchObject({ status: "ENDED", endReason: "CANCELED" });
    expect(mails).toHaveLength(0);
  });

  it("failing does not undo the ending", async () => {
    sendMail.mockRejectedValue(new Error("SMTP down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { ended } = await endWith("unlucky", ({ planId }) => updatePlan(creatorUserId, planId, { active: false }));
      expect(ended).toMatchObject({ status: "ENDED", endReason: "PLAN_WITHDRAWN", credits: 2 });
      expect(errors).toHaveBeenCalledWith("subscription ended mail failed", ended.id, expect.any(Error));
    } finally {
      errors.mockRestore();
    }
  });
});

describe("cancellation confirmation (flag subscriptionCancellation, L.215-1-1 C. conso)", () => {
  let sendMail: MockInstance<typeof mail.sendMail>;
  const flag = (enabled: boolean) => prisma.featureFlag.upsert({ where: { key: "subscriptionCancellation" }, create: { key: "subscriptionCancellation", enabled }, update: { enabled } }).then(resetFlagCache);
  beforeEach(() => { sendMail = vi.spyOn(mail, "sendMail").mockResolvedValue(undefined); });
  afterEach(() => { sendMail.mockRestore(); resetFlagCache(); });
  const cancelMails = () => sendMail.mock.calls.map((c) => c[0]).filter((m) => m.kind === "SUBSCRIPTION_CANCELLED");

  it("is not sent while the flag is off: the cancellation works as before", async () => {
    const sub = await subscribeAndPay((await plan()).id);
    await cancelSubscription(buyerId, sub.id);
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: "ACTIVE", cancelAtPeriodEnd: true });
    expect(cancelMails()).toHaveLength(0);
  });

  it("confirms once, on a durable medium, when it was received, the date it takes effect and its effects", async () => {
    await flag(true);
    const sub = await subscribeAndPay((await plan()).id);
    await cancelSubscription(buyerId, sub.id);
    await cancelSubscription(buyerId, sub.id); // a second click changes nothing and sends nothing
    const mails = cancelMails();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "b@test.local", subject: "Cancellation of your subscription “Weekly fan” confirmed" });
    const effective = new Intl.DateTimeFormat("en", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" }).format(sub.currentPeriodEnd!);
    expect(mails[0].text).toContain(`Subscription reference: ${sub.id}`);
    expect(mails[0].text).toContain(`Cancellation takes effect on: ${effective} (Paris time)`);
    expect(mails[0].text).toContain("We received your cancellation of the subscription “Weekly fan” to Lea on ");
    expect(mails[0].text).toContain("You will not be charged for it any more.");
    expect(mails[0].text).toContain("2 cases left to open");
    expect(mails[0].text).toContain("resume the subscription from your profile");

    // Resumed then cancelled again: a new cancellation, a new confirmation.
    await resumeSubscription(buyerId, sub.id);
    await cancelSubscription(buyerId, sub.id);
    expect(cancelMails()).toHaveLength(2);
    // The renewal sweep then ends it without another email.
    await expire(sub.id);
    await renewDueSubscriptions();
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ status: "ENDED", endReason: "CANCELED" });
    expect(cancelMails()).toHaveLength(2);
    expect(sendMail.mock.calls.filter((c) => c[0].kind === "SUBSCRIPTION_ENDED")).toHaveLength(0);
  });

  it("is in the member's language, and says an unpaid subscription ended at once", async () => {
    await flag(true);
    await prisma.user.update({ where: { id: buyerId }, data: { locale: "fr" } });
    const p = await plan();
    const period = await subscribe({ userId: buyerId, planId: p.id, idempotencyKey: randomUUID(), provider: "mock" });
    await cancelSubscription(buyerId, period.subscriptionId!);
    expect(await prisma.subscription.findUniqueOrThrow({ where: { id: period.subscriptionId! } })).toMatchObject({ status: "ENDED", endReason: "CANCELED" });
    const [m] = cancelMails();
    expect(m.subject).toBe("Résiliation de votre abonnement « Weekly fan » confirmée");
    expect(m.text).toContain("Son premier paiement n'avait pas abouti");
    expect(m.text).not.toContain("reprendre l'abonnement");
  });

  it("failing does not undo the cancellation", async () => {
    await flag(true);
    sendMail.mockRejectedValue(new Error("SMTP down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const sub = await subscribeAndPay((await plan()).id);
      await expect(cancelSubscription(buyerId, sub.id)).resolves.toBeUndefined();
      expect(await prisma.subscription.findUniqueOrThrow({ where: { id: sub.id } })).toMatchObject({ cancelAtPeriodEnd: true });
      expect(errors).toHaveBeenCalledWith("subscription cancellation mail failed", sub.id, expect.any(Error));
    } finally {
      errors.mockRestore();
    }
  });
});
