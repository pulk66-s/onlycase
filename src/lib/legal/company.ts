import { asLocale, localeDef, type Locale } from "@/i18n/config";
import { LEGAL_SOURCE_LOCALE } from "@/i18n/locales";

/**
 * Publisher's legal information. Everything in square brackets must be filled in before going live:
 * these texts are a template and must be reviewed by a lawyer.
 */
export const COMPANY = {
  brand: "OnlyCase",
  legalName: "[Company name]",
  form: "[Legal form, e.g. SAS]",
  capital: "[Share capital] €",
  registration: "[RCS city + SIREN number]",
  vat: "[EU VAT number]",
  address: "[Registered office address]",
  publisher: "[Name of the publication director]",
  email: "[contact@your-domain.com]",
  dpoEmail: "[dpo@your-domain.com]",
  abuseEmail: "[report@your-domain.com]",
  host: { name: "[Host name]", address: "[Host address]", phone: "[Host phone]" },
  mediator: "[Name and contact details of the consumer mediator]",
  paymentProvider: "[Payment provider]",
  ageProvider: "[Age verification provider]",
  updatedAt: "December 1, 2026",
} as const;

/**
 * Version (ISO date) of the legal texts in force, per language of the texts. A member accepts the version of the texts
 * they read: those of their language when it has validated ones (`legalValidated` in src/i18n/locales.ts), the French
 * ones otherwise. Bump a language's date (and `updatedAt`) when its texts change: only the members reading that version
 * are asked to accept again; a change to the French texts, which prevail, should bump every language.
 */
export const TERMS_VERSIONS: Record<string, string> & Record<typeof LEGAL_SOURCE_LOCALE, string> = {
  en: "2026-10-10",
  fr: "2026-10-10",
};

/** The language whose legal texts a member reads: their own when validated, the French texts otherwise. */
export function legalTextLocale(locale: Locale): Locale {
  return localeDef(locale).legalValidated && TERMS_VERSIONS[locale] ? locale : LEGAL_SOURCE_LOCALE;
}

/** The version a member of this language accepts (and must have accepted, see `termsOutdated`). */
export const termsVersionFor = (locale: string): string => TERMS_VERSIONS[legalTextLocale(asLocale(locale))];

/**
 * True when the member must accept the terms again: they never did, or accepted an older version than the one in force
 * for their language. Versions are ISO dates, so a later date is a newer version; a member who accepted a newer version
 * (another language bumped first) is not asked twice.
 */
export const termsOutdated = (acceptedVersion: string | null | undefined, locale: string): boolean =>
  !acceptedVersion || acceptedVersion < termsVersionFor(locale);

/** The most recent version in force in any language: the sitemap's `lastModified` of the legal pages. */
export const LATEST_TERMS_VERSION = Object.values(TERMS_VERSIONS).sort().at(-1)!;

export const LEGAL_PAGES = [
  { slug: "mentions-legales", title: "Legal notice" },
  { slug: "cgu", title: "Terms of Use" },
  { slug: "cgv", title: "Terms of Sale" },
  { slug: "confidentialite", title: "Privacy policy (GDPR)" },
  { slug: "cookies", title: "Cookies and local storage" },
  { slug: "jeu-responsable", title: "Responsible play and odds" },
  { slug: "conditions-createurs", title: "Creator terms" },
  { slug: "fonctionnement", title: "How OnlyCase works" },
  { slug: "signalement", title: "Report content" },
] as const;
export type LegalSlug = (typeof LEGAL_PAGES)[number]["slug"];
