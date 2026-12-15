import type { Prisma } from "@/generated/prisma/client";
import { FRANCE, jurisdictionConfig, memberRulesFrom, normalizeCountry, STRICT_RULES, type Rules } from "@/lib/jurisdiction";
import { prisma } from "./db";
import { AppError } from "./errors";
import { isEnabled } from "./flags";

/** The account column the rules are worked out from: the country of the member's latest request (current location). */
export type CountryFields = { lastCountry: string | null };
export const countrySelect = { lastCountry: true } as const;

/** A member's rules: the French ones for everybody while the `jurisdictions` flag is off. */
export async function memberRules(u: CountryFields): Promise<Rules> {
  return (await isEnabled("jurisdictions")) ? memberRulesFrom(u) : STRICT_RULES;
}

/** Same, from the account id (STRICT_RULES for an unknown account). */
export async function memberRulesOf(userId: string): Promise<Rules> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: countrySelect });
  return u ? memberRules(u) : STRICT_RULES;
}

/**
 * Remembers where the member is now: lastCountry (the rules follow it), and firstCountry the first time (information only).
 * Called on every successful sign-in and on every signed-in request whose country changed (getCurrentUser), whether the
 * flag is on or not. Never throws: a request never fails for it.
 */
export async function rememberCountry(userId: string, country: string | null | undefined) {
  const c = normalizeCountry(country);
  if (!c) return;
  try {
    await prisma.$executeRaw`
      UPDATE "User" SET "lastCountry" = ${c}, "firstCountry" = COALESCE("firstCountry", ${c})
      WHERE "id" = ${userId} AND "deletedAt" IS NULL`;
  } catch (e) {
    console.error("[country]", (e as Error).message);
  }
}

/** Refuses a paid random draw (paid opening, paid subscription) where paid loot boxes are gambling. */
export function assertPaidDrawsAllowed(rules: Rules) {
  if (!rules.paidDraws) throw new AppError("NOT_AVAILABLE_IN_COUNTRY", "Paid openings are not available in your country.");
}

/** The account columns the age check needs. */
export type AgeFields = CountryFields & { ageVerifiedAt: Date | null; adultDeclaredAt: Date | null };
export const ageSelect = { ageVerifiedAt: true, adultDeclaredAt: true, ...countrySelect } as const;

/**
 * Whether a member's age is good enough for buying, crafting, subscribing, trading, combat and becoming a creator: verified by
 * the provider, or (only where the rules by country say so) declared with the adult box at sign-up. Always true while the
 * `ageVerification` flag is off (no verification provider yet).
 */
export async function ageOk(u: AgeFields): Promise<boolean> {
  if (u.ageVerifiedAt || !(await isEnabled("ageVerification"))) return true;
  return u.adultDeclaredAt !== null && (await memberRules(u)).ageCheck === "declared";
}

/** Refuses a member whose age isn't good enough (see ageOk). */
export async function assertAgeVerified(u: AgeFields, message?: string) {
  if (!(await ageOk(u))) throw new AppError("AGE_NOT_VERIFIED", message);
}

/** The same check as a database filter, for listings (trading partners); null when no filter is needed. */
export async function ageOkWhere(): Promise<Prisma.UserWhereInput | null> {
  if (!(await isEnabled("ageVerification"))) return null;
  if (!(await isEnabled("jurisdictions"))) return { ageVerifiedAt: { not: null } };
  // Declared is enough only where the member is now asks for no verification (an unknown country is strict).
  const strict = [...FRANCE, ...jurisdictionConfig().verifiedAge];
  return { OR: [{ ageVerifiedAt: { not: null } }, { adultDeclaredAt: { not: null }, lastCountry: { not: null, notIn: strict } }] };
}
