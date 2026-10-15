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

/* ---------- Subscription plans ---------- */

/** A paid plan costs between these. A free plan (0 €) is allowed too: the creator gives cases away on a schedule. */
export const PLAN_PRICE_MIN_CENTS = 99;
export const PLAN_PRICE_MAX_CENTS = 19_999;
/** How often a subscription renews (and credits its cases), in days. */
export const PLAN_INTERVAL_MIN_DAYS = 1;
export const PLAN_INTERVAL_MAX_DAYS = 90;
export const PLAN_CASES_MIN = 1;
export const PLAN_CASES_MAX = 30;
/** Plans a creator can offer at the same time. */
export const MAX_ACTIVE_PLANS = 5;

export type PlanTerms = { priceCents: number; intervalDays: number; casesPerInterval: number };

export const isFreePlan = (p: { priceCents: number }) => p.priceCents === 0;

/** The first problem with a plan's terms, as an English template and its values (translatable on both sides), or null. */
export function planIssue(p: PlanTerms): [string, Record<string, string | number>] | null {
  if (!Number.isInteger(p.priceCents) || (!isFreePlan(p) && (p.priceCents < PLAN_PRICE_MIN_CENTS || p.priceCents > PLAN_PRICE_MAX_CENTS))) {
    return ["The subscription price must be 0 € (free) or between {min} € and {max} €.", { min: (PLAN_PRICE_MIN_CENTS / 100).toFixed(2), max: (PLAN_PRICE_MAX_CENTS / 100).toFixed(2) }];
  }
  if (!Number.isInteger(p.intervalDays) || p.intervalDays < PLAN_INTERVAL_MIN_DAYS || p.intervalDays > PLAN_INTERVAL_MAX_DAYS) {
    return ["The frequency must be between {min} and {max} days.", { min: PLAN_INTERVAL_MIN_DAYS, max: PLAN_INTERVAL_MAX_DAYS }];
  }
  if (!Number.isInteger(p.casesPerInterval) || p.casesPerInterval < PLAN_CASES_MIN || p.casesPerInterval > PLAN_CASES_MAX) {
    return ["A subscription gives between {min} and {max} cases per period.", { min: PLAN_CASES_MIN, max: PLAN_CASES_MAX }];
  }
  return null;
}

export function planError(p: PlanTerms, t: TFunction = translator("en")): string | null {
  const issue = planIssue(p);
  return issue && t(...issue);
}
