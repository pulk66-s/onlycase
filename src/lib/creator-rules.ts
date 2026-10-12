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

/** Taux minimal d'une rareté qui contient des photos (sinon elles ne sortiraient pratiquement jamais). */
export const MIN_RATE = 0.001;
