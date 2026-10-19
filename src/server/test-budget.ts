import type { BudgetRequestStatus } from "@/generated/prisma/client";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { notifyReview } from "./review-alerts";

/**
 * Feature flag TEST_BUDGET=1 (off by default): the mock payment provider stops being unlimited money. Each account pays its mock
 * purchases from a play budget, granted by the super admin on a request carrying a justification. Only applies to "mock" payments.
 */
export const testBudgetEnabled = () => process.env.TEST_BUDGET === "1";

/** TEST_BUDGET=unlimited: closed beta play money with no budget at all, every mock purchase goes through. */
export const unlimitedPlayMoney = () => process.env.TEST_BUDGET === "unlimited";

/**
 * In production, "mock" is only allowed with TEST_BUDGET=1 or "unlimited" (closed beta): its purchases are play money, so they
 * get no invoice, receipt or spending alert.
 */
export const isPlayMoney = (provider: string) => provider === "mock" && process.env.NODE_ENV === "production";

export const MAX_BUDGET_REQUEST_CENTS = 100_000;
export const MIN_JUSTIFICATION = 10;
export const MAX_JUSTIFICATION = 500;
export const MAX_REVIEW_NOTE = 300;

/** Inside the purchase transaction (user row already locked): takes the amount from the budget, or refuses the purchase. */
export async function chargeTestBudget(tx: Tx, userId: string, provider: string, amountCents: number) {
  if (provider !== "mock" || !testBudgetEnabled()) return;
  const charged = await tx.user.updateMany({ where: { id: userId, testBudgetCents: { gte: amountCents } }, data: { testBudgetCents: { decrement: amountCents } } });
  if (charged.count === 0) {
    throw new AppError("TEST_BUDGET_INSUFFICIENT", "Your test budget is too low for this purchase. Request more from your profile.");
  }
}

export async function getTestBudget(userId: string) {
  if (!testBudgetEnabled()) return { enabled: false as const };
  const [user, requests] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { testBudgetCents: true } }),
    prisma.budgetRequest.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  return {
    enabled: true as const,
    balanceCents: user.testBudgetCents,
    requests: requests.map((r) => ({
      id: r.id, amountCents: r.amountCents, justification: r.justification, status: r.status, reviewNote: r.reviewNote,
      createdAt: r.createdAt.toISOString(), reviewedAt: r.reviewedAt?.toISOString() ?? null,
    })),
  };
}

/** One pending request at a time per account. */
export async function requestTestBudget(userId: string, amountCents: number, justification: string) {
  if (!testBudgetEnabled()) throw new AppError("NOT_FOUND");
  const text = justification.trim();
  if (!Number.isInteger(amountCents) || amountCents < 100 || amountCents > MAX_BUDGET_REQUEST_CENTS) {
    throw new AppError("INVALID_INPUT", "Ask for between 1 € and {max} €.", { max: MAX_BUDGET_REQUEST_CENTS / 100 });
  }
  if (text.length < MIN_JUSTIFICATION || text.length > MAX_JUSTIFICATION) {
    throw new AppError("INVALID_INPUT", "Explain why you need this budget ({min} to {max} characters).", { min: MIN_JUSTIFICATION, max: MAX_JUSTIFICATION });
  }
  const created = await prisma.$transaction(async (tx) => {
    // User lock: two simultaneous requests can't both go through.
    await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    if (await tx.budgetRequest.findFirst({ where: { userId, status: "PENDING" }, select: { id: true } })) {
      throw new AppError("BUDGET_REQUEST_PENDING", "You already have a pending budget request.");
    }
    return tx.budgetRequest.create({ data: { userId, amountCents, justification: text }, include: { user: { select: { username: true } } } });
  });
  const vars = { user: created.user.username, amount: new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(amountCents / 100) };
  void notifyReview({
    kind: "BUDGET_REQUESTED",
    section: "budgets",
    subject: (t) => t("Test budget request from @{user}: {amount}", vars),
    lines: (t) => [t("@{user} asks for a test budget of {amount}:", vars), `« ${text} »`],
  });
  return created;
}

export async function listBudgetRequests(status: BudgetRequestStatus) {
  const rows = await prisma.budgetRequest.findMany({
    where: { status },
    orderBy: { createdAt: status === "PENDING" ? "asc" : "desc" },
    take: 200,
    include: { user: { select: { username: true, email: true, testBudgetCents: true } } },
  });
  return rows.map((r) => ({
    id: r.id, amountCents: r.amountCents, justification: r.justification, status: r.status, reviewNote: r.reviewNote,
    createdAt: r.createdAt.toISOString(), reviewedAt: r.reviewedAt?.toISOString() ?? null,
    user: { username: r.user.username, email: r.user.email, balanceCents: r.user.testBudgetCents },
  }));
}

export const pendingBudgetCount = () => prisma.budgetRequest.count({ where: { status: "PENDING" } });

/** Approves (credits the amount) or refuses a pending request. Final: a decided request can't be decided again. */
export async function decideBudgetRequest(id: string, approve: boolean, note?: string | null) {
  const reviewNote = note?.trim().slice(0, MAX_REVIEW_NOTE) || null;
  return prisma.$transaction(async (tx) => {
    const req = await tx.budgetRequest.findUnique({ where: { id }, select: { userId: true, amountCents: true } });
    if (!req) throw new AppError("NOT_FOUND");
    const claimed = await tx.budgetRequest.updateMany({
      where: { id, status: "PENDING" },
      data: { status: approve ? "APPROVED" : "REJECTED", reviewNote, reviewedAt: new Date() },
    });
    if (claimed.count === 0) throw new AppError("BUDGET_REQUEST_DECIDED", "This request has already been decided.");
    if (approve) await tx.user.update({ where: { id: req.userId }, data: { testBudgetCents: { increment: req.amountCents } } });
    const user = await tx.user.findUniqueOrThrow({ where: { id: req.userId }, select: { testBudgetCents: true } });
    return { balanceCents: user.testBudgetCents };
  });
}
