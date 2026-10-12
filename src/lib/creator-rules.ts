/** Creator business rules, shared between the server and the UI. */
export const PRICE_MIN_CENTS = 99;
export const PRICE_MAX_CENTS = 9_999;
/** The bundle of 10 must cost between 5× and 10× the unit price (a 50% discount at most). */
export const BUNDLE_MIN_FACTOR = 5;
export const MIN_PHOTOS_TO_PUBLISH = 5;
export const MAX_PHOTOS_PER_SERIES = 60;
export const HANDLE_RE = /^[a-z0-9_]{3,24}$/;

export function priceError(priceCents: number, bundlePriceCents: number): string | null {
  if (!Number.isInteger(priceCents) || !Number.isInteger(bundlePriceCents)) return "Prices must be amounts in cents.";
  if (priceCents < PRICE_MIN_CENTS || priceCents > PRICE_MAX_CENTS) {
    return `The price of one opening must be between ${(PRICE_MIN_CENTS / 100).toFixed(2)} € et ${(PRICE_MAX_CENTS / 100).toFixed(2)} €.`;
  }
  if (bundlePriceCents > priceCents * 10) return "The bundle of 10 can't cost more than 10 single openings.";
  if (bundlePriceCents < priceCents * BUNDLE_MIN_FACTOR) return `The bundle of 10 must cost at least ${BUNDLE_MIN_FACTOR} times the unit price.`;
  return null;
}

export const RARITY_ORDER = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"] as const;
const BASE_WEIGHTS = [0.6, 0.25, 0.1, 0.04, 0.01];

/** Preview of a collection's announced rates from the number of photos per rarity (same computation as the server). */
export function previewRates(counts: Record<string, number>) {
  const present = RARITY_ORDER.map((r) => (counts[r] ?? 0) > 0);
  const w = BASE_WEIGHTS.map((x, i) => (present[i] ? x : 0));
  const total = w.reduce((a, b) => a + b, 0);
  return {
    rates: w.map((x) => (total ? x / total : 0)),
    legendaryPity: present[4],
    rarePity: present[2] || present[3],
  };
}
