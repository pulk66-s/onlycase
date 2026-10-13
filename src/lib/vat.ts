/** Default VAT rate (France, standard rate), in basis points. Override with VAT_RATE_BPS. */
export const DEFAULT_VAT_RATE_BPS = 2000;

/**
 * VAT rate applied to sales. One rate for now: sales to consumers in other EU countries are taxed at the customer's country rate
 * (OSS scheme), which needs the buyer's country: see docs/LEGAL_TODO.md.
 */
export function vatRateBps(env: string | undefined = process.env.VAT_RATE_BPS) {
  const n = Number(env);
  return env !== undefined && env !== "" && Number.isInteger(n) && n >= 0 && n <= 3000 ? n : DEFAULT_VAT_RATE_BPS;
}

/** Splits a price including VAT into net + VAT (the VAT is what remains, so net + vat = total exactly). */
export function splitVat(totalCents: number, rateBps: number) {
  const net = Math.round((totalCents * 10_000) / (10_000 + rateBps));
  return { netCents: net, vatCents: totalCents - net };
}
