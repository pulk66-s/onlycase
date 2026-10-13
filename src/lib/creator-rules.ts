import { translator, type TFunction } from "@/i18n/translate";

/** Creator business rules, shared between the server and the UI. */
export const PRICE_MIN_CENTS = 99;
export const PRICE_MAX_CENTS = 9_999;
/** The bundle of 10 must cost between 5x and 10x the unit price (a 50% discount at most). */
export const BUNDLE_MIN_FACTOR = 5;
export const MIN_PHOTOS_TO_PUBLISH = 5;
export const MAX_PHOTOS_PER_SERIES = 60;
/** Photos a creator can offer as a blurred teaser on the case page. */
export const MAX_PREVIEWS_PER_SERIES = 6;
export const HANDLE_RE = /^[a-z0-9_]{3,24}$/;

export function priceError(priceCents: number, bundlePriceCents: number, t: TFunction = translator("en")): string | null {
  if (!Number.isInteger(priceCents) || !Number.isInteger(bundlePriceCents)) return t("Prices must be amounts in cents.");
  if (priceCents < PRICE_MIN_CENTS || priceCents > PRICE_MAX_CENTS) {
    return t("The price of one opening must be between {min} € and {max} €.", { min: (PRICE_MIN_CENTS / 100).toFixed(2), max: (PRICE_MAX_CENTS / 100).toFixed(2) });
  }
  if (bundlePriceCents > priceCents * 10) return t("The bundle of 10 cannot cost more than 10 single openings.");
  if (bundlePriceCents < priceCents * BUNDLE_MIN_FACTOR) return t("The bundle of 10 must cost at least {factor} times the unit price.", { factor: BUNDLE_MIN_FACTOR });
  return null;
}

/** Minimum rate of a rarity that contains photos (otherwise they would practically never come up). */
export const MIN_RATE = 0.001;
