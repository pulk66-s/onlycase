import { Prisma } from "@/generated/prisma/client";
import { craftCostOf } from "@/lib/draw/config";
import { prisma } from "./db";
import { assertNotSelfExcluded } from "./limit";
import { fulfillInTx, SHARDS_PROVIDER, type FulfillResult } from "./draw";
import { AppError } from "./errors";
import { assertAgeVerified } from "./flags";
import { IDEMPOTENCY_KEY_RE } from "./purchases";

export type CraftResult = FulfillResult & { cost: number };

/**
 * Crafts a case: spends the collection's shards to open it once for free. It is a normal opening (same fair draw, pity and
 * log) recorded as a purchase with provider "shards" and amount 0; the shards are debited in the same transaction.
 * Idempotent per `idempotencyKey`, like a purchase.
 */
export async function craftCase(userId: string, caseSlug: string, idempotencyKey: string): Promise<CraftResult> {
  if (!IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
    throw new AppError("IDEMPOTENCY_CONFLICT", "Invalid Idempotency-Key (8 to 128 characters A-Z, 0-9, _ or -)");
  }
  const replay = () => replayCraft(userId, idempotencyKey, caseSlug);
  const previous = await replay();
  if (previous) return previous;

  // Same rule as a purchase: the client seed is chosen after the server seed hash is published.
  const active = await prisma.serverSeed.findFirst({ where: { userId, revealedAt: null }, select: { clientSeed: true } });
  if (!active?.clientSeed) throw new AppError("CLIENT_SEED_REQUIRED", "Choose your client seed before opening a case.");

  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { ageVerifiedAt: true, selfExcludedUntil: true } });
      if (!user) throw new AppError("UNAUTHENTICATED");
      await assertAgeVerified(user.ageVerifiedAt);
      assertNotSelfExcluded(user.selfExcludedUntil);

      const kase = await tx.case.findUnique({ where: { slug: caseSlug }, include: { series: { include: { creator: true } } } });
      if (!kase) throw new AppError("NOT_FOUND");
      if (!kase.active || kase.series.status !== "LIVE" || !kase.series.creator.active) throw new AppError("CASE_UNAVAILABLE");
      if (kase.series.creator.userId === userId) throw new AppError("OWN_CASE", "You can't open your own draws.");

      const now = new Date();
      const purchase = await tx.purchase.create({
        data: { userId, caseId: kase.id, quantity: 1, amountCents: 0, provider: SHARDS_PROVIDER, idempotencyKey, status: "PAID", paidAt: now },
      });
      // Throws INSUFFICIENT_SHARDS when the balance is too low: the whole transaction, purchase included, is rolled back.
      const result = await fulfillInTx(tx, purchase.id);
      return { ...result, cost: craftCostOf(kase) };
    });
  } catch (e) {
    // Two requests with the same key at the same time: the second picks up the first one's result.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const again = await replay();
      if (again) return again;
    }
    throw e;
  }
}

async function replayCraft(userId: string, idempotencyKey: string, caseSlug: string): Promise<CraftResult | null> {
  const p = await prisma.purchase.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
    include: { case: { include: { series: true } } },
  });
  if (!p) return null;
  if (p.provider !== SHARDS_PROVIDER || p.case.slug !== caseSlug) throw new AppError("IDEMPOTENCY_CONFLICT");
  const result = await prisma.$transaction((tx) => fulfillInTx(tx, p.id));
  return { ...result, cost: craftCostOf(p.case) };
}
