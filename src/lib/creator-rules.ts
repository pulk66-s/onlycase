/** Règles métier des créateurs, partagées entre le serveur et l'interface. */
export const PRICE_MIN_CENTS = 99;
export const PRICE_MAX_CENTS = 9_999;
/** Le lot de 10 doit coûter entre 5× et 10× le prix unitaire (une remise de 50 % maximum). */
export const BUNDLE_MIN_FACTOR = 5;
export const MIN_PHOTOS_TO_PUBLISH = 5;
export const MAX_PHOTOS_PER_SERIES = 60;
export const HANDLE_RE = /^[a-z0-9_]{3,24}$/;

export function priceError(priceCents: number, bundlePriceCents: number): string | null {
  if (!Number.isInteger(priceCents) || !Number.isInteger(bundlePriceCents)) return "Les prix doivent être des montants en centimes.";
  if (priceCents < PRICE_MIN_CENTS || priceCents > PRICE_MAX_CENTS) {
    return `Le prix d'une ouverture doit être compris entre ${(PRICE_MIN_CENTS / 100).toFixed(2)} € et ${(PRICE_MAX_CENTS / 100).toFixed(2)} €.`;
  }
  if (bundlePriceCents > priceCents * 10) return "Le lot de 10 ne peut pas coûter plus que 10 ouvertures à l'unité.";
  if (bundlePriceCents < priceCents * BUNDLE_MIN_FACTOR) return `Le lot de 10 doit coûter au moins ${BUNDLE_MIN_FACTOR} fois le prix unitaire.`;
  return null;
}

export const RARITY_ORDER = ["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"] as const;
const BASE_WEIGHTS = [0.6, 0.25, 0.1, 0.04, 0.01];

/** Aperçu des taux annoncés d'une collection d'après le nombre de photos par rareté (même calcul que le serveur). */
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
