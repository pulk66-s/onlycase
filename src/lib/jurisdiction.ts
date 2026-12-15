/**
 * Rules that depend on where a member is (flag `jurisdictions`, off by default): the French obligations only apply to members
 * in France, the EU consumer rules to members in the EU/EEA, and the countries with their own requirements keep them.
 *
 * What never depends on the country (and is therefore not here): creators' identity verification (KYC) and the depicted
 * people's age and consent, the declared-adult box at sign-up, the public age gate, the DSA tools, GDPR, the connection log
 * and the identity retention (obligations of the operator, which is French, whoever the member is), self-exclusion and the
 * spending limits a member sets.
 *
 * The country is an ISO 3166-1 alpha-2 code (upper case). An unknown country (no geolocation, private address, an account
 * not seen since the flag was switched on) gets the French rules: being unsure never relaxes anything.
 */
export type Rules = {
  /** "verified": buying, crafting, subscribing, trading, combat and becoming a creator need an age verified by the provider
   *  (France: loi SREN / référentiel Arcom; other countries with an age-assurance law for adult content).
   *  "declared": the adult box ticked at sign-up is enough. */
  ageCheck: "verified" | "declared";
  /** Waiver of the right of withdrawal before the first paid opening (EU directive 2011/83, art. 16 m; L.221-28 13° in France). */
  withdrawalWaiver: boolean;
  /** French online cancellation of a subscription (L.215-1-1 and D.215-1 C. conso), with the confirmation email. */
  frenchCancellation: boolean;
  /** Paid random draws (cases bought with money, paid subscriptions). Off where paid loot boxes count as gambling. */
  paidDraws: boolean;
};

/** Everything on: France, and any member whose country is unknown. */
export const STRICT_RULES: Rules = { ageCheck: "verified", withdrawalWaiver: true, frenchCancellation: true, paidDraws: true };

/** EU and EEA member states (withdrawal right of directive 2011/83). */
export const EEA = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL",
  "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO",
  // French overseas departments and collectivities geolocate under their own codes.
  "GP", "MQ", "GF", "RE", "YT", "MF", "BL", "PM", "NC", "PF", "WF",
]);

/** France, with its overseas territories (they are under the same law for these rules). */
export const FRANCE = new Set(["FR", "GP", "MQ", "GF", "RE", "YT", "MF", "BL", "PM", "NC", "PF", "WF"]);

/**
 * Countries with an age-assurance law for adult content (to keep in step with the lawyer): United Kingdom (Online Safety Act),
 * Germany (JMStV), Italy (AGCOM), Ireland (Online Safety Code), Spain, United States (state laws, which a country lookup cannot
 * tell apart, so the whole country), Australia. Override with JURISDICTION_VERIFIED_AGE (comma-separated codes; France is
 * always in it).
 */
export const DEFAULT_VERIFIED_AGE = ["GB", "DE", "IT", "IE", "ES", "US", "AU"];

/** Countries where paid loot boxes are treated as gambling (Belgium). Override with JURISDICTION_NO_PAID_DRAWS. */
export const DEFAULT_NO_PAID_DRAWS = ["BE"];

export type JurisdictionConfig = { verifiedAge: ReadonlySet<string>; noPaidDraws: ReadonlySet<string> };

const codes = (raw: string | undefined, fallback: string[]) =>
  new Set((raw?.trim() ? raw.split(",") : fallback).map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)));

/** The configuration from the environment (or the defaults above). */
export function jurisdictionConfig(env: Record<string, string | undefined> = process.env): JurisdictionConfig {
  return { verifiedAge: codes(env.JURISDICTION_VERIFIED_AGE, DEFAULT_VERIFIED_AGE), noPaidDraws: codes(env.JURISDICTION_NO_PAID_DRAWS, DEFAULT_NO_PAID_DRAWS) };
}

/** A valid country code, upper case, or null ("XX", "T1" and other placeholders some lookups give are not countries). */
export function normalizeCountry(raw: string | null | undefined): string | null {
  const c = raw?.trim().toUpperCase();
  return c && /^[A-Z]{2}$/.test(c) && c !== "XX" && c !== "ZZ" ? c : null;
}

/** The rules for one country. */
export function rulesFor(country: string | null | undefined, config: JurisdictionConfig = jurisdictionConfig()): Rules {
  const c = normalizeCountry(country);
  if (!c || FRANCE.has(c)) return STRICT_RULES;
  return {
    ageCheck: config.verifiedAge.has(c) ? "verified" : "declared",
    withdrawalWaiver: EEA.has(c),
    frenchCancellation: false,
    paidDraws: !config.noPaidDraws.has(c),
  };
}

/** The strictest of several rule sets: a member seen in France once keeps the French rules from a trip or a VPN abroad. */
export function strictest(...all: Rules[]): Rules {
  return {
    ageCheck: all.some((r) => r.ageCheck === "verified") ? "verified" : "declared",
    withdrawalWaiver: all.some((r) => r.withdrawalWaiver),
    frenchCancellation: all.some((r) => r.frenchCancellation),
    paidDraws: all.every((r) => r.paidDraws),
  };
}

/** A member's rules from the countries recorded on the account (first one seen, last one seen). */
export const memberRulesFrom = (u: { firstCountry: string | null; lastCountry: string | null }, config = jurisdictionConfig()) =>
  strictest(rulesFor(u.firstCountry, config), rulesFor(u.lastCountry, config));
