import type { Tx } from "./db";

/** Delay before a raised spending limit takes effect (cooling-off period). */
export const LIMIT_RAISE_DELAY_MS = 48 * 3_600_000;

/** Applies the user's pending limit increase once its delay has elapsed. Call before reading the limit. */
export async function applyDueLimit(db: Tx, userId: string) {
  await db.$executeRaw`
    UPDATE "User"
    SET "weeklySpendLimitCents" = "pendingWeeklySpendLimitCents", "pendingWeeklySpendLimitCents" = NULL, "pendingLimitAt" = NULL
    WHERE "id" = ${userId} AND "pendingLimitAt" IS NOT NULL AND "pendingLimitAt" <= now()`;
}
