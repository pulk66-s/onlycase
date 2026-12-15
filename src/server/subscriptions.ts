import { Prisma } from "@/generated/prisma/client";
import { asLocale } from "@/i18n/config";
import { isFreePlan, MAX_ACTIVE_PLANS, planIssue, type PlanTerms } from "@/lib/creator-rules";
import { creatorShareOfSales } from "@/lib/revenue-share";
import { requireCreator } from "./creator";
import { prisma, type Tx } from "./db";
import { FREE_PLAN_PROVIDER, fulfillInTx, SUBSCRIPTION_PROVIDER, type FulfillResult } from "./draw";
import { AppError } from "./errors";
import { getFlags, isEnabled } from "./flags";
import { ageSelect, assertAgeVerified, assertPaidDrawsAllowed, memberRules, memberRulesOf, type AgeFields } from "./jurisdiction";
import { applyDueLimit, assertNotSelfExcluded } from "./limit";
import { mails, sendMail } from "./mail";
import { dropCoverUrl } from "./media-url";
import { checkoutSubscription, paymentProviderName } from "./payments";
import { IDEMPOTENCY_KEY_RE, weeklySpendCents } from "./purchases";
import { chargeTestBudget } from "./test-budget";

/*
 * Creator subscriptions. A creator offers plans ("every 7 days, 2 openings of this drop for 4.99 €"). Each billing period is a
 * `Purchase` of kind SUBSCRIPTION — so it goes through the spending limit, the invoice, the receipt and the sales dashboards like
 * any sale — whose fulfilment credits the subscription with its cases. The subscriber opens them whenever they like: each opening
 * is a normal fair draw recorded as a free purchase (provider "subscription"), exactly like a case crafted with shards.
 * A free plan (0 €) works the same way, its periods recorded with the "free" provider: confirmed at once, no payment, no invoice.
 */

const DAY_MS = 86_400_000;

type CaseWithSeries = { active: boolean; series: { status: string; creator: { active: boolean } } };
const caseAvailable = (k: CaseWithSeries) => k.active && k.series.status === "LIVE" && k.series.creator.active;

function checkKey(idempotencyKey: string) {
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new AppError("IDEMPOTENCY_CONFLICT", "Invalid Idempotency-Key (8 to 128 characters A-Z, 0-9, _ or -)");
  }
}

/* ---------- Creator side: plans ---------- */

export type PlanInput = PlanTerms & { caseId: string; name: string; description?: string | null };

function cleanName(name: string) {
  const n = name.trim();
  if (n.length < 2 || n.length > 60) throw new AppError("INVALID_INPUT", "Subscription name: 2 to 60 characters.");
  return n;
}
function checkTerms(terms: PlanTerms) {
  const issue = planIssue(terms);
  if (issue) throw new AppError("INVALID_PRICE", ...issue);
}
async function checkActivePlanCount(creatorId: string) {
  if ((await prisma.subscriptionPlan.count({ where: { creatorId, active: true } })) >= MAX_ACTIVE_PLANS) {
    throw new AppError("INVALID_INPUT", "You can offer at most {max} subscriptions at the same time.", { max: MAX_ACTIVE_PLANS });
  }
}

export async function createPlan(userId: string, input: PlanInput) {
  const creator = await requireCreator(userId);
  const kase = await prisma.case.findFirst({ where: { id: input.caseId, series: { creatorId: creator.id } }, select: { id: true } });
  if (!kase) throw new AppError("NOT_FOUND");
  const name = cleanName(input.name);
  const terms = { priceCents: input.priceCents, intervalDays: input.intervalDays, casesPerInterval: input.casesPerInterval };
  checkTerms(terms);
  await checkActivePlanCount(creator.id);
  return prisma.subscriptionPlan.create({
    data: { creatorId: creator.id, caseId: kase.id, name, description: input.description?.trim().slice(0, 300) || null, ...terms },
  });
}

async function ownedPlan(userId: string, planId: string) {
  const creator = await requireCreator(userId);
  const plan = await prisma.subscriptionPlan.findFirst({ where: { id: planId, creatorId: creator.id } });
  if (!plan) throw new AppError("NOT_FOUND");
  return plan;
}

/**
 * Everything but the drop can change at any time: current subscribers keep the terms they agreed to, new ones get the new terms.
 * Withdrawing a plan (`active: false`) closes it to new subscribers and stops renewals at the end of the current periods.
 */
export async function updatePlan(userId: string, planId: string, input: Partial<Omit<PlanInput, "caseId">> & { active?: boolean }) {
  const plan = await ownedPlan(userId, planId);
  const terms = {
    priceCents: input.priceCents ?? plan.priceCents,
    intervalDays: input.intervalDays ?? plan.intervalDays,
    casesPerInterval: input.casesPerInterval ?? plan.casesPerInterval,
  };
  checkTerms(terms);
  if (input.active === true && !plan.active) await checkActivePlanCount(plan.creatorId);
  await prisma.subscriptionPlan.update({
    where: { id: planId },
    data: {
      ...terms,
      ...(input.name !== undefined && { name: cleanName(input.name) }),
      ...(input.description !== undefined && { description: input.description?.trim().slice(0, 300) || null }),
      ...(input.active !== undefined && { active: input.active }),
    },
  });
}

/** Only a plan nobody ever subscribed to can be deleted; otherwise it is withdrawn. */
export async function deletePlan(userId: string, planId: string) {
  await ownedPlan(userId, planId);
  if ((await prisma.subscription.count({ where: { planId } })) > 0) {
    throw new AppError("SERIES_LOCKED", "This subscription already has subscribers: withdraw it instead of deleting it.");
  }
  await prisma.subscriptionPlan.delete({ where: { id: planId } });
}

/** The creator's plans for the studio, with their subscribers, what they brought in (VAT included) and the creator's share of it. */
export async function listCreatorPlans(creatorId: string, revenueShareBps: number) {
  const plans = await prisma.subscriptionPlan.findMany({
    where: { creatorId },
    orderBy: { createdAt: "asc" },
    include: { case: { select: { id: true, name: true, series: { select: { title: true } } } } },
  });
  const ids = plans.map((p) => p.id);
  const [active, revenue] = await Promise.all([
    prisma.subscription.groupBy({ by: ["planId"], where: { planId: { in: ids }, status: "ACTIVE" }, _count: { _all: true } }),
    prisma.$queryRaw<{ planId: string; amountCents: number; netCents: number | null; count: bigint }[]>`
      SELECT s."planId", p."amountCents", i."netCents", COUNT(*) AS count
      FROM "Purchase" p JOIN "Subscription" s ON s."id" = p."subscriptionId" LEFT JOIN "Invoice" i ON i."purchaseId" = p."id"
      WHERE p."kind" = 'SUBSCRIPTION' AND p."status" = 'FULFILLED' AND s."planId" = ANY(${ids})
      GROUP BY 1, 2, 3`,
  ]);
  const activeBy = new Map(active.map((a) => [a.planId, a._count._all]));
  return plans.map((p) => {
    const rows = revenue.filter((r) => r.planId === p.id);
    const gross = rows.reduce((sum, r) => sum + r.amountCents * Number(r.count), 0);
    return {
      id: p.id, name: p.name, description: p.description, active: p.active,
      priceCents: p.priceCents, intervalDays: p.intervalDays, casesPerInterval: p.casesPerInterval,
      case: { id: p.case.id, name: p.case.name, seriesTitle: p.case.series.title },
      subscribers: activeBy.get(p.id) ?? 0, grossCents: gross, creatorShareCents: creatorShareOfSales(rows, revenueShareBps),
    };
  });
}

/** Plans members can subscribe to right now: open, and their drop on sale. */
export async function listPublicPlans(where: { creatorId?: string; caseId?: string }) {
  const plans = await prisma.subscriptionPlan.findMany({
    where: { ...where, active: true, case: { active: true, series: { status: "LIVE", creator: { active: true } } } },
    orderBy: { priceCents: "asc" },
    include: { case: { select: { slug: true, name: true, priceCents: true, coverKey: true, series: { select: { title: true, slug: true, coverKey: true } } } } },
  });
  const on = (await getFlags()).caseCovers;
  return plans.map((p) => ({
    id: p.id, name: p.name, description: p.description,
    priceCents: p.priceCents, intervalDays: p.intervalDays, casesPerInterval: p.casesPerInterval,
    case: { slug: p.case.slug, name: p.case.name, priceCents: p.case.priceCents, seriesTitle: p.case.series.title, coverUrl: dropCoverUrl(p.case, p.case.series, on) },
  }));
}

/* ---------- Member side ---------- */

type ChargeableUser = AgeFields & {
  withdrawalWaivedAt: Date | null; selfExcludedUntil: Date | null; weeklySpendLimitCents: number | null;
  bannedAt: Date | null; deletedAt: Date | null;
};

/**
 * Locks the user (two simultaneous charges cannot exceed the limit together) and checks they may be charged `amountCents`.
 * Nothing to charge (free plan): no withdrawal waiver or spending limit, but age verification and self-exclusion still apply.
 */
async function lockChargeableUser(tx: Tx, userId: string, amountCents: number) {
  await applyDueLimit(tx, userId);
  const [user] = await tx.$queryRaw<ChargeableUser[]>`
    SELECT "ageVerifiedAt", "adultDeclaredAt", "lastCountry", "withdrawalWaivedAt", "selfExcludedUntil", "weeklySpendLimitCents", "bannedAt", "deletedAt"
    FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  if (!user || user.bannedAt || user.deletedAt) throw new AppError("UNAUTHENTICATED");
  await assertAgeVerified(user);
  assertNotSelfExcluded(user.selfExcludedUntil);
  if (amountCents === 0) return;
  // Rules by country (flag `jurisdictions`): no paid draw where loot boxes are gambling, the waiver only in the EU/EEA.
  const rules = await memberRules(user);
  assertPaidDrawsAllowed(rules);
  if (!user.withdrawalWaivedAt && rules.withdrawalWaiver) throw new AppError("WITHDRAWAL_WAIVER_REQUIRED", "Confirm that you want immediate delivery and waive your right of withdrawal before your first purchase.");
  if (user.weeklySpendLimitCents !== null && (await weeklySpendCents(tx, userId)) + amountCents > user.weeklySpendLimitCents) {
    throw new AppError("SPEND_LIMIT_REACHED");
  }
}

/**
 * Subscribes to a plan: records the first billing period (a pending purchase) to be paid with `checkoutSubscription`.
 * Idempotent per `idempotencyKey`, like a purchase. Subscribing again after a subscription ended reuses it (credits left included).
 */
export async function subscribe(input: { userId: string; planId: string; idempotencyKey: string; provider: string }) {
  const { userId, planId, idempotencyKey } = input;
  checkKey(idempotencyKey);
  const replay = () => findPeriodByKey(userId, idempotencyKey, planId);
  const previous = await replay();
  if (previous) return previous;

  try {
    return await prisma.$transaction(async (tx) => {
      const plan = await tx.subscriptionPlan.findUnique({ where: { id: planId }, include: { creator: true, case: { include: { series: { include: { creator: true } } } } } });
      if (!plan) throw new AppError("NOT_FOUND");
      if (!plan.active || !caseAvailable(plan.case)) throw new AppError("PLAN_UNAVAILABLE", "This subscription is no longer offered.");
      if (plan.creator.userId === userId) throw new AppError("OWN_CASE", "You can't subscribe to your own drops.");
      await lockChargeableUser(tx, userId, plan.priceCents);

      const existing = await tx.subscription.findUnique({ where: { userId_planId: { userId, planId } } });
      if (existing?.status === "ACTIVE") throw new AppError("ALREADY_SUBSCRIBED", "You are already subscribed to this plan.");
      const terms = { priceCents: plan.priceCents, intervalDays: plan.intervalDays, casesPerInterval: plan.casesPerInterval };
      const provider = isFreePlan(terms) ? FREE_PLAN_PROVIDER : input.provider;
      await chargeTestBudget(tx, userId, provider, terms.priceCents);
      const sub = await tx.subscription.upsert({
        where: { userId_planId: { userId, planId } },
        create: { userId, planId, ...terms },
        update: { ...terms, status: "INCOMPLETE", cancelAtPeriodEnd: false },
      });
      return tx.purchase.create({
        data: {
          userId, caseId: plan.caseId, kind: "SUBSCRIPTION", subscriptionId: sub.id, quantity: terms.casesPerInterval,
          amountCents: terms.priceCents, provider, idempotencyKey,
        },
      });
    });
  } catch (e) {
    // Two requests with the same key at the same time: the second picks up the first one's period.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const again = await replay();
      if (again) return again;
    }
    throw e;
  }
}

async function findPeriodByKey(userId: string, idempotencyKey: string, planId: string) {
  const p = await prisma.purchase.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    include: { subscription: { select: { planId: true } } },
  });
  if (!p) return null;
  if (p.kind !== "SUBSCRIPTION" || p.subscription?.planId !== planId) throw new AppError("IDEMPOTENCY_CONFLICT");
  return p;
}

async function ownedSubscription(userId: string, subscriptionId: string) {
  const sub = await prisma.subscription.findFirst({ where: { id: subscriptionId, userId }, include: { plan: true } });
  if (!sub) throw new AppError("NOT_FOUND");
  return sub;
}

/**
 * Cancels at the end of the current period (already credited cases stay usable). A subscription never paid ends at once.
 * With the flag subscriptionCancellation, the member then gets the confirmation L.215-1-1 C. conso asks for, on a durable medium
 * (an email): when the cancellation was received, the date it takes effect and its effects. Only the request that actually
 * cancelled sends it (a second click sends nothing); a failed email is logged and never undoes the cancellation.
 */
export async function cancelSubscription(userId: string, subscriptionId: string) {
  const sub = await ownedSubscription(userId, subscriptionId);
  const now = new Date();
  let effectiveAt: Date | null = null;
  if (sub.status === "ACTIVE") {
    const { count } = await prisma.subscription.updateMany({ where: { id: sub.id, status: "ACTIVE", cancelAtPeriodEnd: false }, data: { cancelAtPeriodEnd: true } });
    if (count > 0) effectiveAt = sub.currentPeriodEnd ?? now;
  } else if (sub.status === "INCOMPLETE") {
    const { count } = await prisma.subscription.updateMany({ where: { id: sub.id, status: "INCOMPLETE" }, data: { status: "ENDED", endedAt: now, endReason: "CANCELED" } });
    if (count > 0) effectiveAt = now;
  }
  // The French confirmation only for members under French rules (flag `jurisdictions`; everyone while it is off).
  if (!effectiveAt || !(await isEnabled("subscriptionCancellation")) || !(await memberRulesOf(userId)).frenchCancellation) return;
  await notifyCancellation(sub.id, now, effectiveAt, sub.status === "INCOMPLETE")
    .catch((e) => console.error("subscription cancellation mail failed", sub.id, e));
}

/** The cancellation confirmation (flag subscriptionCancellation), in the member's language. */
async function notifyCancellation(subscriptionId: string, receivedAt: Date, effectiveAt: Date, immediate: boolean) {
  const sub = await prisma.subscription.findUniqueOrThrow({
    where: { id: subscriptionId },
    select: {
      id: true, credits: true, priceCents: true, user: { select: { email: true, locale: true, deletedAt: true } },
      plan: { select: { name: true, creator: { select: { displayName: true } } } },
    },
  });
  if (sub.user.deletedAt) return;
  await sendMail(mails.subscriptionCancelled(sub.user.email, {
    reference: sub.id, plan: sub.plan.name, creator: sub.plan.creator.displayName, credits: sub.credits,
    free: sub.priceCents === 0, receivedAt, effectiveAt, immediate,
  }, asLocale(sub.user.locale)));
}

/** Undoes a cancellation before the period ends. */
export async function resumeSubscription(userId: string, subscriptionId: string) {
  const sub = await ownedSubscription(userId, subscriptionId);
  if (sub.status !== "ACTIVE") throw new AppError("PLAN_UNAVAILABLE", "This subscription has ended: subscribe again from the creator's page.");
  if (!sub.plan.active) throw new AppError("PLAN_UNAVAILABLE", "This subscription is no longer offered.");
  await prisma.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: false } });
}

export type SubscriptionOpenResult = FulfillResult & { credits: number };

/**
 * Opens `quantity` cases credited by a subscription. A normal opening (same fair draw, pity and log) recorded as a free purchase;
 * the credits are debited in the same transaction. Idempotent per `idempotencyKey`. Lock order: Subscription → Purchase → …
 */
export async function openFromSubscription(userId: string, subscriptionId: string, quantity: number, idempotencyKey: string): Promise<SubscriptionOpenResult> {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new AppError("INVALID_QUANTITY");
  checkKey(idempotencyKey);
  const replay = () => replayOpening(userId, subscriptionId, idempotencyKey);
  const previous = await replay();
  if (previous) return previous;

  // Same rule as a purchase: the client seed is chosen after the server seed hash is published.
  const active = await prisma.serverSeed.findFirst({ where: { userId, revealedAt: null }, select: { clientSeed: true } });
  if (!active?.clientSeed) throw new AppError("CLIENT_SEED_REQUIRED", "Choose your client seed before opening a case.");

  try {
    return await prisma.$transaction(async (tx) => {
      const [sub] = await tx.$queryRaw<{ credits: number; planId: string }[]>`
        SELECT "credits", "planId" FROM "Subscription" WHERE "id" = ${subscriptionId} AND "userId" = ${userId} FOR UPDATE`;
      if (!sub) throw new AppError("NOT_FOUND");
      const user = await tx.user.findUnique({ where: { id: userId }, select: { ...ageSelect, selfExcludedUntil: true } });
      if (!user) throw new AppError("UNAUTHENTICATED");
      await assertAgeVerified(user);
      assertNotSelfExcluded(user.selfExcludedUntil);
      if (sub.credits < quantity) throw new AppError("NO_CREDITS", "Not enough cases left on this subscription.");

      const plan = await tx.subscriptionPlan.findUniqueOrThrow({ where: { id: sub.planId }, include: { case: { include: { series: { include: { creator: true } } } } } });
      if (!caseAvailable(plan.case)) throw new AppError("CASE_UNAVAILABLE");

      const now = new Date();
      await tx.subscription.update({ where: { id: subscriptionId }, data: { credits: { decrement: quantity } } });
      const purchase = await tx.purchase.create({
        data: {
          userId, caseId: plan.caseId, subscriptionId, quantity, amountCents: 0, provider: SUBSCRIPTION_PROVIDER, idempotencyKey,
          status: "PAID", paidAt: now,
        },
      });
      const result = await fulfillInTx(tx, purchase.id);
      return { ...result, credits: sub.credits - quantity };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const again = await replay();
      if (again) return again;
    }
    throw e;
  }
}

async function replayOpening(userId: string, subscriptionId: string, idempotencyKey: string): Promise<SubscriptionOpenResult | null> {
  const p = await prisma.purchase.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } }, select: { id: true, provider: true, subscriptionId: true } });
  if (!p) return null;
  if (p.provider !== SUBSCRIPTION_PROVIDER || p.subscriptionId !== subscriptionId) throw new AppError("IDEMPOTENCY_CONFLICT");
  const result = await prisma.$transaction((tx) => fulfillInTx(tx, p.id));
  const sub = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId }, select: { credits: true } });
  return { ...result, credits: sub.credits };
}

/** The member's subscriptions (renewing the ones that are due first), the ones still active or with cases left. */
export async function listMySubscriptions(userId: string) {
  await renewDueSubscriptions({ userId });
  const subs = await prisma.subscription.findMany({
    where: { userId, OR: [{ status: "ACTIVE" }, { credits: { gt: 0 } }, { status: "ENDED", endedAt: { gte: new Date(Date.now() - 30 * DAY_MS) } }] },
    orderBy: { createdAt: "desc" },
    include: {
      plan: {
        include: {
          creator: { select: { handle: true, displayName: true } },
          case: { include: { series: { include: { creator: true } } } },
        },
      },
    },
  });
  const on = (await getFlags()).caseCovers;
  return subs.map((s) => ({
    id: s.id, status: s.status, cancelAtPeriodEnd: s.cancelAtPeriodEnd, credits: s.credits,
    priceCents: s.priceCents, intervalDays: s.intervalDays, casesPerInterval: s.casesPerInterval,
    currentPeriodEnd: s.currentPeriodEnd, endedAt: s.endedAt, endReason: s.endReason,
    plan: { id: s.plan.id, name: s.plan.name, offered: s.plan.active },
    creator: s.plan.creator,
    case: {
      slug: s.plan.case.slug, name: s.plan.case.name, available: caseAvailable(s.plan.case),
      seriesTitle: s.plan.case.series.title, coverUrl: dropCoverUrl(s.plan.case, s.plan.case.series, on),
    },
  }));
}

/** The member's subscriptions that can open this case (for the case page). */
export async function subscriptionCreditsFor(userId: string, caseId: string) {
  const subs = await prisma.subscription.findMany({
    where: { userId, credits: { gt: 0 }, plan: { caseId } },
    select: { id: true, credits: true, plan: { select: { name: true } } },
  });
  return subs.map((s) => ({ id: s.id, credits: s.credits, planName: s.plan.name }));
}

/* ---------- Renewals ---------- */

/** Why a renewal could not be charged, from the error that blocked it. */
function endReasonOf(e: unknown): string {
  if (!(e instanceof AppError)) return "PAYMENT_FAILED";
  switch (e.code) {
    case "SELF_EXCLUDED": return "SELF_EXCLUDED";
    case "SPEND_LIMIT_REACHED": return "SPEND_LIMIT_REACHED";
    case "PLAN_UNAVAILABLE": return "PLAN_WITHDRAWN";
    case "CASE_UNAVAILABLE": case "NOT_AVAILABLE_IN_COUNTRY": return "CASE_UNAVAILABLE";
    case "UNAUTHENTICATED": case "AGE_NOT_VERIFIED": case "WITHDRAWAL_WAIVER_REQUIRED": return "ACCOUNT_CLOSED";
    default: return "PAYMENT_FAILED";
  }
}

const endSubscription = (db: Tx | typeof prisma, id: string, reason: string) =>
  db.subscription.update({ where: { id }, data: { status: "ENDED", endedAt: new Date(), endReason: reason, cancelAtPeriodEnd: false } });

/** End reasons the member chose themselves: no ending email (the cancellation was confirmed when it was asked for, flag subscriptionCancellation). */
const MEMBER_END_REASONS = new Set(["CANCELED"]);

/**
 * Ends a still active subscription outside any transaction, then emails the member why. The email goes after the commit and
 * only from the call that actually ended it (so at most once); a failed email is logged and never undoes the ending.
 */
async function endAndNotify(id: string, reason: string) {
  const { count } = await prisma.subscription.updateMany({
    where: { id, status: "ACTIVE" },
    data: { status: "ENDED", endedAt: new Date(), endReason: reason, cancelAtPeriodEnd: false },
  });
  if (count === 0 || MEMBER_END_REASONS.has(reason)) return;
  await notifySubscriptionEnded(id).catch((e) => console.error("subscription ended mail failed", id, e));
}

/** Tells the member their subscription stopped, in their language. A deleted account has no address left to write to. */
async function notifySubscriptionEnded(subscriptionId: string) {
  const sub = await prisma.subscription.findUniqueOrThrow({
    where: { id: subscriptionId },
    select: {
      endReason: true, credits: true, user: { select: { email: true, locale: true, deletedAt: true } },
      plan: { select: { name: true, creator: { select: { displayName: true } } } },
    },
  });
  if (!sub.endReason || MEMBER_END_REASONS.has(sub.endReason) || sub.user.deletedAt) return;
  await sendMail(mails.subscriptionEnded(sub.user.email, {
    reason: sub.endReason, plan: sub.plan.name, creator: sub.plan.creator.displayName, credits: sub.credits,
  }, asLocale(sub.user.locale)));
}

/**
 * Bills the next period of every active subscription whose period is over, or ends it (cancelled by the member, plan withdrawn,
 * drop off sale, self-exclusion, spending limit…). Safe to run from several places at once: each period has a deterministic
 * idempotency key, so it is charged once at most. Runs periodically (src/instrumentation.ts) and when a member lists their subscriptions.
 */
export async function renewDueSubscriptions(opts: { userId?: string } = {}) {
  const due = await prisma.subscription.findMany({
    where: { status: "ACTIVE", currentPeriodEnd: { lte: new Date() }, ...(opts.userId && { userId: opts.userId }) },
    select: { id: true },
    take: 500,
  });
  let renewed = 0, ended = 0;
  for (const { id } of due) {
    try {
      if (await renewOne(id)) renewed++; else ended++;
    } catch (e) {
      console.error("subscription renewal failed", id, e);
    }
  }
  return { renewed, ended };
}

const isWriteConflict = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2034";

/** Two renewals of the same subscription at once can collide in the database (write conflict): run it again, it is idempotent. */
async function retryOnWriteConflict<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) { if (i >= attempts || !isWriteConflict(e)) throw e; }
  }
}

/** True when the subscription was renewed, false when it ended (or someone else already handled it). */
async function renewOne(subscriptionId: string): Promise<boolean> {
  const { userId } = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId }, select: { userId: true } });
  let purchase;
  try {
    purchase = await retryOnWriteConflict(() => prisma.$transaction(async (tx) => {
      // Lock order: User → Subscription (the user lock is taken by lockChargeableUser for the spending limit).
      const sub = await tx.subscription.findUniqueOrThrow({ where: { id: subscriptionId }, include: { plan: { include: { case: { include: { series: { include: { creator: true } } } } } } } });
      if (sub.status !== "ACTIVE" || !sub.currentPeriodEnd || sub.currentPeriodEnd > new Date()) return null;
      if (sub.cancelAtPeriodEnd) { await endSubscription(tx, sub.id, "CANCELED"); return null; }
      if (!sub.plan.active) throw new AppError("PLAN_UNAVAILABLE");
      if (!caseAvailable(sub.plan.case)) throw new AppError("CASE_UNAVAILABLE");
      await lockChargeableUser(tx, userId, sub.priceCents);
      // One key per period. Once we hold the user lock, a renewal of this period that started first has committed its billing
      // period: stop here instead of locking the subscription it is crediting (that order would deadlock with its confirmation).
      const idempotencyKey = `renew-${sub.id}-${sub.currentPeriodEnd.getTime()}`;
      if (await tx.purchase.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } }, select: { id: true } })) return null;
      await tx.$queryRaw`SELECT 1 FROM "Subscription" WHERE "id" = ${sub.id} FOR UPDATE`;
      const provider = isFreePlan(sub) ? FREE_PLAN_PROVIDER : paymentProviderName();
      // TEST_BUDGET=1: a renewal the play budget can't cover ends the subscription (PAYMENT_FAILED).
      await chargeTestBudget(tx, userId, provider, sub.priceCents);
      return tx.purchase.create({
        data: {
          userId, caseId: sub.plan.caseId, kind: "SUBSCRIPTION", subscriptionId: sub.id, quantity: sub.casesPerInterval,
          amountCents: sub.priceCents, provider,
          idempotencyKey,
        },
      });
    }));
  } catch (e) {
    // Another renewal of the same period got there first (duplicate key), or kept colliding (write conflict): leave it to that one,
    // or to the next sweep. Neither is a reason to end the subscription.
    if (isWriteConflict(e) || (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) return false;
    await endAndNotify(subscriptionId, endReasonOf(e));
    return false;
  }
  if (!purchase) return false;
  try {
    await retryOnWriteConflict(() => checkoutSubscription(purchase));
    return true;
  } catch (e) {
    console.error("subscription renewal payment failed", subscriptionId, e);
    await prisma.purchase.update({ where: { id: purchase.id }, data: { status: "FAILED" } });
    await endAndNotify(subscriptionId, "PAYMENT_FAILED");
    return false;
  }
}
