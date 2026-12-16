import { Prisma } from "@/generated/prisma/client";
import { prisma, type Tx } from "./db";
import { asLocale } from "@/i18n/config";
import { mails, sendMail } from "./mail";
import { issueInvoice, type SellerSnapshot } from "./invoices";
import { checkSpendAlert } from "./spend-alerts";
import { applyDueLimit, assertNotSelfExcluded } from "./limit";
import { caseOpenable } from "./draw-pool";
import { FREE_PROVIDERS, fulfillInTx, lockPurchase, type FulfillResult, type LockedPurchase } from "./draw";
import { AppError } from "./errors";
import { inBackground } from "./background";
import { assertAgeVerified, assertPaidDrawsAllowed, memberRules, type AgeFields } from "./jurisdiction";
import { chargeTestBudget, isPlayMoney } from "./test-budget";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

export type CreatePurchaseInput = {
  userId: string;
  caseSlug: string;
  quantity: number;
  /** Provided by the client (Idempotency-Key header): a double click creates only one purchase. */
  idempotencyKey: string;
  provider: string;
};

/** Total committed over a rolling 7 days (pending purchases count, otherwise the limit can be bypassed). */
export async function weeklySpendCents(db: Tx | typeof prisma, userId: string): Promise<number> {
  const agg = await db.purchase.aggregate({
    where: {
      userId,
      status: { in: ["PENDING", "PAID", "FULFILLED"] },
      createdAt: { gte: new Date(Date.now() - WEEK_MS) },
    },
    _sum: { amountCents: true },
  });
  return agg._sum.amountCents ?? 0;
}

export async function createPurchase(input: CreatePurchaseInput) {
  const { userId, caseSlug, quantity, idempotencyKey, provider } = input;
  if (quantity !== 1 && quantity !== 10) throw new AppError("INVALID_QUANTITY");
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new AppError("IDEMPOTENCY_CONFLICT", "Invalid Idempotency-Key (8 to 128 characters A-Z, 0-9, _ or -)");
  }

  const existing = await findByIdempotencyKey(userId, idempotencyKey, caseSlug, quantity);
  if (existing) return existing;

  // The client seed must have been chosen after the server seed hash was published, before any payment.
  const active = await prisma.serverSeed.findFirst({ where: { userId, revealedAt: null }, select: { clientSeed: true } });
  if (!active?.clientSeed) throw new AppError("CLIENT_SEED_REQUIRED", "Choose your client seed before opening a case.");

  try {
    return await prisma.$transaction(async (tx) => {
      await applyDueLimit(tx, userId);
      // User lock: two simultaneous purchases cannot exceed the limit together.
      const [user] = await tx.$queryRaw<(AgeFields & { withdrawalWaivedAt: Date | null; selfExcludedUntil: Date | null; weeklySpendLimitCents: number | null })[]>`
        SELECT "ageVerifiedAt", "adultDeclaredAt", "lastCountry", "withdrawalWaivedAt", "selfExcludedUntil", "weeklySpendLimitCents" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      if (!user) throw new AppError("UNAUTHENTICATED");
      await assertAgeVerified(user);
      assertNotSelfExcluded(user.selfExcludedUntil);
      // Rules by country (flag `jurisdictions`): the waiver only in the EU/EEA, no paid draw where loot boxes are gambling.
      const rules = await memberRules(user);
      if (!user.withdrawalWaivedAt && rules.withdrawalWaiver) throw new AppError("WITHDRAWAL_WAIVER_REQUIRED", "Confirm that you want immediate delivery and waive your right of withdrawal before your first purchase.");

      const kase = await tx.case.findUnique({ where: { slug: caseSlug }, include: { series: { include: { creator: true } } } });
      if (!kase) throw new AppError("NOT_FOUND");
      if (!kase.active || kase.series.status !== "LIVE" || !kase.series.creator.active) throw new AppError("CASE_UNAVAILABLE");
      if (kase.series.creator.userId === userId) throw new AppError("OWN_CASE", "You can't buy your own draws.");
      if (!(await caseOpenable(tx, kase))) throw new AppError("CASE_UNAVAILABLE");

      const amountCents = quantity === 10 ? kase.bundlePriceCents : kase.priceCents;
      if (amountCents > 0) assertPaidDrawsAllowed(rules);
      if (user.weeklySpendLimitCents !== null) {
        const spent = await weeklySpendCents(tx, userId);
        if (spent + amountCents > user.weeklySpendLimitCents) throw new AppError("SPEND_LIMIT_REACHED");
      }
      await chargeTestBudget(tx, userId, provider, amountCents);

      return tx.purchase.create({
        data: { userId, caseId: kase.id, quantity, amountCents, provider, idempotencyKey },
      });
    });
  } catch (e) {
    // Two requests with the same key at the same time: the second picks up the first one's purchase.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const again = await findByIdempotencyKey(userId, idempotencyKey, caseSlug, quantity);
      if (again) return again;
    }
    throw e;
  }
}

async function findByIdempotencyKey(userId: string, idempotencyKey: string, caseSlug: string, quantity: number) {
  const p = await prisma.purchase.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    include: { case: { select: { slug: true } } },
  });
  if (!p) return null;
  if (p.case.slug !== caseSlug || p.quantity !== quantity) throw new AppError("IDEMPOTENCY_CONFLICT");
  return p;
}

/**
 * Called when the provider confirms payment (webhook). Idempotent: a replayed
 * webhook returns the draws already dealt instead of making new ones.
 */
export async function confirmPayment(purchaseId: string, providerRef: string): Promise<FulfillResult> {
  const result = await prisma.$transaction(async (tx) => {
    const p = await lockPurchase(tx, purchaseId);
    if (p.status === "PENDING") {
      await tx.purchase.update({ where: { id: purchaseId }, data: { status: "PAID", paidAt: new Date(), providerRef } });
    } else if (p.status !== "PAID" && p.status !== "FULFILLED") {
      throw new AppError("PURCHASE_NOT_PAID", "Purchase is {status}", { status: p.status });
    }
    return fulfillInTx(tx, purchaseId);
  });
  // Invoice and emails go out once the payment is committed, after the answer: the opening never waits for them, and a slow or
  // failing mail server never blocks or undoes the purchase. A graceful stop still waits for them (see inBackground).
  inBackground("post-payment mails", () => afterPayment(purchaseId));
  return result;
}

const DAY_MS = 86_400_000;

/**
 * Called when the provider confirms a subscription's billing period. Activates the subscription, moves it to its next period
 * and credits the period's cases. Idempotent: a replayed webhook credits nothing more.
 */
export async function confirmSubscriptionPayment(purchaseId: string, providerRef: string) {
  const credited = await prisma.$transaction(async (tx) => {
    const p = await lockPurchase(tx, purchaseId);
    if (p.kind !== "SUBSCRIPTION" || !p.subscriptionId) throw new AppError("NOT_FOUND");
    if (p.status === "FULFILLED") return false;
    if (p.status === "PENDING") {
      await tx.purchase.update({ where: { id: purchaseId }, data: { status: "PAID", paidAt: new Date(), providerRef } });
    } else if (p.status !== "PAID") {
      throw new AppError("PURCHASE_NOT_PAID", "Purchase is {status}", { status: p.status });
    }
    await creditSubscriptionInTx(tx, p);
    return true;
  });
  if (credited) await Promise.race([afterPayment(purchaseId), new Promise((r) => setTimeout(r, 5000))]).catch((e) => console.error("post-payment mails failed", e));
}

/** Lock order: Purchase → Subscription. */
async function creditSubscriptionInTx(tx: Tx, p: LockedPurchase) {
  const [sub] = await tx.$queryRaw<{ status: string; currentPeriodEnd: Date | null; intervalDays: number }[]>`
    SELECT "status"::text AS "status", "currentPeriodEnd", "intervalDays" FROM "Subscription" WHERE "id" = ${p.subscriptionId} FOR UPDATE`;
  const now = new Date();
  const interval = sub.intervalDays * DAY_MS;
  // A renewal follows on from the previous period; the first period, or a renewal late by more than a whole period
  // (missed periods are never billed afterwards), starts now.
  const prevEnd = sub.status === "ACTIVE" ? sub.currentPeriodEnd : null;
  const start = prevEnd && prevEnd.getTime() + interval > now.getTime() ? prevEnd : now;
  await tx.subscription.update({
    where: { id: p.subscriptionId! },
    data: {
      status: "ACTIVE", currentPeriodStart: start, currentPeriodEnd: new Date(start.getTime() + interval),
      credits: { increment: p.quantity }, endedAt: null, endReason: null,
    },
  });
  await tx.purchase.update({ where: { id: p.id }, data: { status: "FULFILLED", fulfilledAt: now } });
}

/** What follows a committed payment: the receipt, then the spending alert if a threshold was crossed. */
async function afterPayment(purchaseId: string) {
  const p = await prisma.purchase.findUnique({ where: { id: purchaseId }, select: { userId: true, provider: true } });
  if (!p || FREE_PROVIDERS.includes(p.provider) || isPlayMoney(p.provider)) return;
  // The invoice exists whether or not the email goes through.
  await issueInvoice(purchaseId).catch((e) => console.error("invoice failed", e));
  await sendReceipt(purchaseId).catch((e) => console.error("receipt mail failed", e));
  await checkSpendAlert(p.userId).catch((e) => console.error("spend alert failed", e));
}

/** Emails the invoice of a paid purchase (durable medium, L.221-13), at most once. Crafts with shards have none. */
export async function sendReceipt(purchaseId: string) {
  const claimed = await prisma.purchase.updateMany({
    where: { id: purchaseId, receiptSentAt: null, status: "FULFILLED", provider: { notIn: FREE_PROVIDERS }, amountCents: { gt: 0 } },
    data: { receiptSentAt: new Date() },
  });
  if (claimed.count === 0) return;
  try {
    const inv = await issueInvoice(purchaseId);
    if (!inv) return;
    const user = await prisma.user.findUniqueOrThrow({ where: { id: inv.userId }, select: { email: true, locale: true, withdrawalWaivedAt: true } });
    await sendMail(mails.receipt(user.email, {
      invoiceId: inv.id, number: inv.number, issuedAt: inv.issuedAt, waivedAt: user.withdrawalWaivedAt, item: inv.description, quantity: inv.quantity,
      currency: inv.currency, provider: inv.paymentProvider, totalCents: inv.totalCents, netCents: inv.netCents, vatCents: inv.vatCents,
      vatRateBps: inv.vatRateBps, seller: inv.seller as SellerSnapshot,
    }, asLocale(user.locale)));
  } catch (e) {
    await prisma.purchase.update({ where: { id: purchaseId }, data: { receiptSentAt: null } }).catch(() => {});
    throw e;
  }
}
