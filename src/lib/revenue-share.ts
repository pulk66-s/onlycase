import { splitVat, vatRateBps } from "./vat";

/**
 * The creator's revenue share, in ONE place (mirrored in rust/crates/economy/src/revenue_share.rs).
 *
 * The creator terms pay `revenueShareBps` of the price paid by members « hors taxes et hors frais du prestataire de paiement »:
 *
 *     share = floor((amount incl. VAT − VAT − PSP fee) × revenueShareBps / 10 000)        per paid purchase
 *
 * - VAT: the one actually invoiced when the purchase has an invoice (`Invoice.netCents`, frozen at issue time), otherwise the
 *   split at the current rate (`VAT_RATE_BPS`, 20 % by default; EU OSS rates by buyer country are still to be decided).
 * - PSP fee: `PSP_FEE_FIXED_CENTS` + `PSP_FEE_BPS` of the amount incl. VAT (rounded half up), 0 by default since the payment
 *   provider is a mock; the real provider's fee model is still to be decided.
 * - Rounding: down, per purchase, so the creator is never shown more than is due; a total is the sum of per-purchase shares.
 * - Only paid, fulfilled purchases count (free openings carry no amount; refunds and chargebacks are not fulfilled).
 *
 * Before (until 2026-12): floor(amount incl. VAT × bps / 10 000), e.g. 2,99 € at 80 % gave 2,39 € instead of 1,99 €.
 */
export type ShareConfig = { vatRateBps: number; pspFeeFixedCents: number; pspFeeBps: number };

/** An amount paid, with the net of its invoice when one was issued. */
export type Sale = { amountCents: number; netCents: number | null };

/** Integer from 0 to `max`, read like `vatRateBps` reads `VAT_RATE_BPS`; anything else is 0. */
function feeVar(env: string | undefined, max: number) {
  const n = Number(env);
  return env !== undefined && env !== "" && Number.isInteger(n) && n >= 0 && n <= max ? n : 0;
}

/** Fixed part of the PSP fee per paid purchase, in cents (`PSP_FEE_FIXED_CENTS`, 0 to 1000, default 0). */
export const pspFeeFixedCents = (env: string | undefined = process.env.PSP_FEE_FIXED_CENTS) => feeVar(env, 1000);

/** Proportional part of the PSP fee, in basis points of the amount incl. VAT (`PSP_FEE_BPS`, 0 to 2000, default 0). */
export const pspFeeBps = (env: string | undefined = process.env.PSP_FEE_BPS) => feeVar(env, 2000);

export function shareConfig(): ShareConfig {
  return { vatRateBps: vatRateBps(), pspFeeFixedCents: pspFeeFixedCents(), pspFeeBps: pspFeeBps() };
}

/** PSP fee of a paid amount (none on a zero amount). */
export function pspFeeCents(amountCents: number, cfg: ShareConfig) {
  if (amountCents <= 0) return 0;
  return cfg.pspFeeFixedCents + Math.round((amountCents * cfg.pspFeeBps) / 10_000);
}

/** The creator's share of one paid purchase (see above), never negative. */
export function creatorShareCents(sale: Sale, revenueShareBps: number, cfg: ShareConfig = shareConfig()) {
  if (sale.amountCents <= 0) return 0;
  const net = sale.netCents ?? splitVat(sale.amountCents, cfg.vatRateBps).netCents;
  const base = Math.max(0, net - pspFeeCents(sale.amountCents, cfg));
  return Math.floor((base * revenueShareBps) / 10_000);
}

/** Sum of the shares of identical sales counted `count` times (rows of a `GROUP BY "amountCents", invoice "netCents"`). */
export function creatorShareOfSales(sales: (Sale & { count: number | bigint })[], revenueShareBps: number, cfg: ShareConfig = shareConfig()) {
  return sales.reduce((sum, s) => sum + Number(s.count) * creatorShareCents(s, revenueShareBps, cfg), 0);
}
