import { prisma } from "./db";
import { AppError } from "./errors";

/**
 * Monthly budget of the paid verification providers. Didit bills every check from one monthly credit shared by all its
 * workflows ($10 a month on the free plan since 1 November 2026, reset each month, never carried over): the creators' KYC
 * (kyc.ts) and the members' age checks (age-verification.ts) draw on it together. Each new session adds its estimated cost
 * to the month's total (ProviderUsage); a session that would take the total past the budget is refused, so the provider
 * never bills beyond the free credit. Reused pending sessions cost nothing.
 *
 * The estimate is on the safe side: a session counts once opened, even if the member never finishes it (Didit only bills
 * finished checks). Months are calendar months in UTC.
 *
 * Settings (cents): DIDIT_MONTHLY_BUDGET_CENTS (default 1000 = $10, the free credit; raise it on a paid plan),
 * DIDIT_KYC_COST_CENTS (default 33: ID document + passive liveness + face match + device check),
 * DIDIT_AGE_COST_CENTS (default 20: age estimation + passive liveness).
 */
export type VerificationKind = "kyc" | "age";

type Budget = { budgetCents: number; costCents: Record<VerificationKind, number> };

const BUDGETS: Record<string, () => Budget> = {
  didit: () => ({
    budgetCents: cents("DIDIT_MONTHLY_BUDGET_CENTS", 1000),
    costCents: { kyc: cents("DIDIT_KYC_COST_CENTS", 33), age: cents("DIDIT_AGE_COST_CENTS", 20) },
  }),
};

/** A whole number of cents from the environment, or the default when unset or not a non-negative integer. */
function cents(name: string, fallback: number): number {
  const v = process.env[name]?.trim();
  return v && /^\d+$/.test(v) ? Number(v) : fallback;
}

/** "2026-12": the UTC calendar month the provider's credit is counted in. */
export function usageMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** Longest a Prisma transaction may stay open around the provider's call (its own timeout is 15 s). */
const TX_TIMEOUT_MS = 25_000;

/**
 * Opens a paid session within the provider's monthly budget: `open` calls the provider and records the session; it runs
 * only if the session's cost still fits, and the cost is counted only if it succeeds. The month's row is locked during the
 * call, so two members can't both take the last of the credit. Providers without a budget (none configured) just run `open`.
 */
export async function withinBudget<T>(provider: string, kind: VerificationKind, open: () => Promise<T>): Promise<T> {
  if (!Object.hasOwn(BUDGETS, provider)) return open();
  const { budgetCents, costCents } = BUDGETS[provider]();
  const cost = costCents[kind];
  const now = new Date();
  const month = usageMonth(now);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      INSERT INTO "ProviderUsage" ("provider", "month", "spentCents", "sessions", "updatedAt")
      VALUES (${provider}, ${month}, 0, 0, ${now}) ON CONFLICT DO NOTHING`;
    const [row] = await tx.$queryRaw<{ spentCents: number }[]>`
      SELECT "spentCents" FROM "ProviderUsage" WHERE "provider" = ${provider} AND "month" = ${month} FOR UPDATE`;
    if (row.spentCents + cost > budgetCents) {
      console.warn(`[verification-budget] ${provider}: monthly budget reached (${row.spentCents}/${budgetCents} cents in ${month}), ${kind} session refused`);
      throw new AppError("VERIFICATION_BUDGET_REACHED", "Verifications are paused until next month: this month's quota is used up.");
    }
    const result = await open();
    await tx.providerUsage.update({
      where: { provider_month: { provider, month } },
      data: { spentCents: { increment: cost }, sessions: { increment: 1 } },
    });
    return result;
  }, { timeout: TX_TIMEOUT_MS, maxWait: TX_TIMEOUT_MS });
}
