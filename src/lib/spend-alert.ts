export type SpendAlertLevel = "NEAR_LIMIT" | "LIMIT_REACHED" | "HIGH_SPEND";

/** Share of the weekly limit from which the user is warned. */
export const NEAR_LIMIT_RATIO = 0.8;
/** Without any personal limit, weekly spending from which the user is warned. */
export const HIGH_SPEND_CENTS = 10_000;

/** Which alert, if any, applies to the spending of the last 7 days. */
export function spendAlertLevel(spentCents: number, limitCents: number | null): SpendAlertLevel | null {
  if (limitCents === null) return spentCents >= HIGH_SPEND_CENTS ? "HIGH_SPEND" : null;
  if (limitCents <= 0) return null; // paused: nothing can be spent
  if (spentCents >= limitCents) return "LIMIT_REACHED";
  return spentCents >= limitCents * NEAR_LIMIT_RATIO ? "NEAR_LIMIT" : null;
}
