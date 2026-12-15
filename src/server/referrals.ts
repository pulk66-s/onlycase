import { Prisma } from "@/generated/prisma/client";
import { MAX_REWARDED_REFERRALS, newReferralCode, normalizeReferralCode, REFERRAL_CREDITS } from "@/lib/referral";
import { prisma, type Tx } from "./db";
import { fulfillInTx, REFERRAL_PROVIDER, type FulfillResult } from "./draw";
import { AppError } from "./errors";
import { isEnabled } from "./flags";
import { assertAgeVerified, type AgeFields } from "./jurisdiction";
import { assertNotSelfExcluded } from "./limit";
import { appUrl } from "./mail";
import { IDEMPOTENCY_KEY_RE } from "./purchases";

/*
 * Referrals, offered by the platform. Every member has a personal link (/?ref=CODE). Opening it leaves the code in a cookie;
 * the account then created (password, Google, or a closed-beta invitation whose request came through the link) remembers its
 * referrer. Once the new account's email address is verified, the referrer earns REFERRAL_CREDITS referral credits (up to
 * MAX_REWARDED_REFERRALS referred accounts). One credit opens any case for free: a normal fair draw recorded as a free purchase
 * (provider "referral"), like a streak reward's. Feature flag "referrals".
 */

/** Cookie keeping the code of the referral link a visitor came through, until they create their account. */
export const REFERRAL_COOKIE = "oc_ref";
export const REFERRAL_COOKIE_DAYS = 30;

/** The member a referral code belongs to, if they can still refer someone (account open, not banned) and referrals are on. */
export async function referrerByCode(raw: string | null | undefined) {
  const code = normalizeReferralCode(raw);
  if (!code || !(await isEnabled("referrals"))) return null;
  return prisma.user.findFirst({ where: { referralCode: code, bannedAt: null, deletedAt: null }, select: { id: true, username: true } });
}

/**
 * Referrer of an account being created for `email`: the referral link it came through, otherwise the one its closed-beta access
 * request came through (the person may sign up from another device than the one they requested access from).
 */
export async function referrerForSignup(email: string, code: string | null | undefined, db: Pick<Tx, "accessRequest"> = prisma) {
  const byCode = await referrerByCode(code);
  if (byCode) return byCode.id;
  if (!(await isEnabled("referrals"))) return null;
  const req = await db.accessRequest.findUnique({ where: { email }, select: { referrerId: true } });
  return req?.referrerId ?? null;
}

/**
 * Rewards the referrer of a newly verified account. Called whenever an address gets verified; does nothing for an account
 * without a referrer, not verified yet, or already rewarded (one Referral per referee). Lock order: referrer's User → Referral.
 */
export async function rewardReferral(refereeId: string) {
  const referee = await prisma.user.findUnique({ where: { id: refereeId }, select: { referredById: true, emailVerifiedAt: true } });
  if (!referee?.referredById || !referee.emailVerifiedAt || !(await isEnabled("referrals"))) return false;
  const referrerId = referee.referredById;
  return prisma.$transaction(async (tx) => {
    // Referrer lock: two referees verified at once can't both take the last rewarded place.
    const [referrer] = await tx.$queryRaw<{ bannedAt: Date | null; deletedAt: Date | null }[]>`
      SELECT "bannedAt", "deletedAt" FROM "User" WHERE "id" = ${referrerId} FOR UPDATE`;
    if (!referrer || referrer.bannedAt || referrer.deletedAt) return false;
    if ((await tx.referral.count({ where: { referrerId } })) >= MAX_REWARDED_REFERRALS) return false;
    const created = await tx.referral.createMany({ data: [{ referrerId, refereeId, credits: REFERRAL_CREDITS }], skipDuplicates: true });
    if (created.count === 0) return false;
    await tx.user.update({ where: { id: referrerId }, data: { referralCredits: { increment: REFERRAL_CREDITS } } });
    return true;
  });
}

/** The member's referral code, created the first time it is asked for. */
async function ensureReferralCode(userId: string) {
  for (let i = 0; i < 5; i++) {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { referralCode: true } });
    if (user.referralCode) return user.referralCode;
    try {
      // Only set when still empty, so two first visits at once end up with the same code.
      await prisma.user.updateMany({ where: { id: userId, referralCode: null }, data: { referralCode: newReferralCode() } });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e; // code already taken: draw another
    }
  }
  throw new AppError("INVALID_INPUT", "Couldn't create your referral link, try again.");
}

/** The member's referral section: their link, credits, and the accounts created through it. */
export async function getMyReferrals(userId: string) {
  const code = await ensureReferralCode(userId);
  const [user, referees, rewarded] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { referralCredits: true } }),
    prisma.user.findMany({
      where: { referredById: userId, deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { username: true, createdAt: true, referralReceived: { select: { credits: true } } },
    }),
    prisma.referral.count({ where: { referrerId: userId } }),
  ]);
  return {
    code,
    link: `${appUrl()}/?ref=${code}`,
    credits: user.referralCredits,
    creditsPerReferral: REFERRAL_CREDITS,
    rewarded,
    maxRewarded: MAX_REWARDED_REFERRALS,
    referees: referees.map((r) => ({ username: r.username, joinedAt: r.createdAt.toISOString(), credits: r.referralReceived?.credits ?? null })),
  };
}

export type ReferralOpenResult = FulfillResult & { credits: number };

/**
 * Opens `quantity` cases of any drop with referral credits: a normal opening (same fair draw, pity and log) recorded as a free
 * purchase, the credits debited in the same transaction. Idempotent per `idempotencyKey`. Lock order: User → Purchase → …
 */
export async function openWithReferralCredits(userId: string, caseSlug: string, quantity: number, idempotencyKey: string): Promise<ReferralOpenResult> {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new AppError("INVALID_QUANTITY");
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) throw new AppError("IDEMPOTENCY_CONFLICT", "Invalid Idempotency-Key (8 to 128 characters A-Z, 0-9, _ or -)");
  const replay = () => replayOpening(userId, caseSlug, idempotencyKey);
  const previous = await replay();
  if (previous) return previous;

  // Same rule as a purchase: the client seed is chosen after the server seed hash is published.
  const active = await prisma.serverSeed.findFirst({ where: { userId, revealedAt: null }, select: { clientSeed: true } });
  if (!active?.clientSeed) throw new AppError("CLIENT_SEED_REQUIRED", "Choose your client seed before opening a case.");

  try {
    return await prisma.$transaction(async (tx) => {
      const [user] = await tx.$queryRaw<(AgeFields & { selfExcludedUntil: Date | null; referralCredits: number })[]>`
        SELECT "ageVerifiedAt", "adultDeclaredAt", "firstCountry", "lastCountry", "selfExcludedUntil", "referralCredits" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      if (!user) throw new AppError("UNAUTHENTICATED");
      await assertAgeVerified(user);
      assertNotSelfExcluded(user.selfExcludedUntil);
      if (user.referralCredits < quantity) throw new AppError("NO_CREDITS", "Not enough referral credits left.");

      const kase = await tx.case.findUnique({ where: { slug: caseSlug }, include: { series: { include: { creator: true } } } });
      if (!kase) throw new AppError("NOT_FOUND");
      if (!kase.active || kase.series.status !== "LIVE" || !kase.series.creator.active) throw new AppError("CASE_UNAVAILABLE");
      if (kase.series.creator.userId === userId) throw new AppError("OWN_CASE", "You can't open your own drops with referral credits.");

      await tx.user.update({ where: { id: userId }, data: { referralCredits: { decrement: quantity } } });
      const purchase = await tx.purchase.create({
        data: { userId, caseId: kase.id, quantity, amountCents: 0, provider: REFERRAL_PROVIDER, idempotencyKey, status: "PAID", paidAt: new Date() },
      });
      const result = await fulfillInTx(tx, purchase.id);
      return { ...result, credits: user.referralCredits - quantity };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const again = await replay();
      if (again) return again;
    }
    throw e;
  }
}

async function replayOpening(userId: string, caseSlug: string, idempotencyKey: string): Promise<ReferralOpenResult | null> {
  const p = await prisma.purchase.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    select: { id: true, provider: true, case: { select: { slug: true } } },
  });
  if (!p) return null;
  if (p.provider !== REFERRAL_PROVIDER || p.case.slug !== caseSlug) throw new AppError("IDEMPOTENCY_CONFLICT");
  const result = await prisma.$transaction((tx) => fulfillInTx(tx, p.id));
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { referralCredits: true } });
  return { ...result, credits: user.referralCredits };
}
