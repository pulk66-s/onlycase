import { Prisma } from "@/generated/prisma/client";
import { prisma, type Tx } from "./db";
import { fulfillInTx, lockPurchase, type FulfillResult } from "./draw";
import { AppError } from "./errors";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

export type CreatePurchaseInput = {
  userId: string;
  caseSlug: string;
  quantity: number;
  /** Fourni par le client (en-tête Idempotency-Key) : un double clic ne crée qu'un achat. */
  idempotencyKey: string;
  provider: string;
};

/** Total engagé sur 7 jours glissants (les achats en attente comptent, sinon la limite est contournable). */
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
    throw new AppError("IDEMPOTENCY_CONFLICT", "Idempotency-Key invalide (8 à 128 caractères A-Z, 0-9, _ ou -)");
  }

  const existing = await findByIdempotencyKey(userId, idempotencyKey, caseSlug, quantity);
  if (existing) return existing;

  // La graine client doit avoir été choisie après la publication du hash de la graine serveur, avant tout paiement.
  const active = await prisma.serverSeed.findFirst({ where: { userId, revealedAt: null }, select: { clientSeed: true } });
  if (!active?.clientSeed) throw new AppError("CLIENT_SEED_REQUIRED", "Choisis ta graine client avant d'ouvrir une case.");

  try {
    return await prisma.$transaction(async (tx) => {
      // Verrou sur l'utilisateur : deux achats simultanés ne peuvent pas dépasser la limite ensemble.
      const [user] = await tx.$queryRaw<{ ageVerifiedAt: Date | null; weeklySpendLimitCents: number | null }[]>`
        SELECT "ageVerifiedAt", "weeklySpendLimitCents" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      if (!user) throw new AppError("UNAUTHENTICATED");
      if (!user.ageVerifiedAt) throw new AppError("AGE_NOT_VERIFIED");

      const kase = await tx.case.findUnique({ where: { slug: caseSlug }, include: { series: { include: { creator: true } } } });
      if (!kase) throw new AppError("NOT_FOUND");
      if (!kase.active || kase.series.status !== "LIVE" || !kase.series.creator.active) throw new AppError("CASE_UNAVAILABLE");
      if (kase.series.creator.userId === userId) throw new AppError("OWN_CASE", "Tu ne peux pas acheter tes propres tirages.");

      const amountCents = quantity === 10 ? kase.bundlePriceCents : kase.priceCents;
      if (user.weeklySpendLimitCents !== null) {
        const spent = await weeklySpendCents(tx, userId);
        if (spent + amountCents > user.weeklySpendLimitCents) throw new AppError("SPEND_LIMIT_REACHED");
      }

      return tx.purchase.create({
        data: { userId, caseId: kase.id, quantity, amountCents, provider, idempotencyKey },
      });
    });
  } catch (e) {
    // Deux requêtes avec la même clé en même temps : la seconde récupère l'achat de la première.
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
 * Appelé quand le prestataire confirme le paiement (webhook). Idempotent : un webhook
 * rejoué renvoie les tirages déjà distribués au lieu d'en refaire.
 */
export function confirmPayment(purchaseId: string, providerRef: string): Promise<FulfillResult> {
  return prisma.$transaction(async (tx) => {
    const p = await lockPurchase(tx, purchaseId);
    if (p.status === "PENDING") {
      await tx.purchase.update({ where: { id: purchaseId }, data: { status: "PAID", paidAt: new Date(), providerRef } });
    } else if (p.status !== "PAID" && p.status !== "FULFILLED") {
      throw new AppError("PURCHASE_NOT_PAID", `Purchase is ${p.status}`);
    }
    return fulfillInTx(tx, purchaseId);
  });
}
