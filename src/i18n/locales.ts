import type { FlagKey } from "@/lib/flags";

/**
 * The one list of interface languages, shared by the Next app and the Rust services (`npx tsx rust/tools/export-i18n.ts`
 * writes it to rust/crates/platform/src/i18n/locales.json, and a test fails while that copy is stale).
 *
 * Adding a language is data: an entry here, its dictionary (src/i18n/<code>/), its line in `DICTIONARIES`
 * (translate.ts) and, for a gated one, its flag. Everything else (cookie, Accept-Language, URL prefix, hreflang,
 * sitemap, formats, plurals, legal fallback) reads this list.
 */
export type LocaleDef = {
  /** ISO 639-1 code: the `oc_locale` cookie, `User.locale`, `<html lang>`, the `/fr` URL prefix. */
  code: string;
  /** BCP-47 tag `Intl` formats dates, numbers and amounts with in the interface. */
  tag: string;
  /** Name of the language in itself, for the language menu. */
  name: string;
  /** URL prefix of the indexable public pages ("" for the default language, served at the bare paths). */
  prefix: string;
  /** Open Graph `og:locale`. */
  ogLocale: string;
  /**
   * `true`: always offered. `{ flag }`: offered (menu, Accept-Language, URL prefix, hreflang, sitemap) only while that
   * feature flag is on; until then its prefix answers 404 and nothing links to it.
   */
  enabled: true | { flag: FlagKey };
  /**
   * The legal texts (CGU, CGV, privacy…) exist in this language in a version validated by a lawyer. When false, the
   * legal pages show the French text, which prevails, with a banner saying a validated translation is on its way.
   */
  legalValidated: boolean;
};

export const LOCALE_REGISTRY = [
  { code: "en", tag: "en-GB", name: "English", prefix: "", ogLocale: "en_GB", enabled: true, legalValidated: true },
  { code: "fr", tag: "fr-FR", name: "Français", prefix: "/fr", ogLocale: "fr_FR", enabled: true, legalValidated: true },
  { code: "es", tag: "es-ES", name: "Español", prefix: "/es", ogLocale: "es_ES", enabled: { flag: "lang_es" }, legalValidated: false },
] as const satisfies readonly LocaleDef[];

/** The source language: dictionary keys are its text, it fills any gap, and its pages are the bare paths (x-default). */
export const SOURCE_LOCALE = "en";
/** The language whose legal texts prevail ("la version française fait foi") and stand in for unvalidated translations. */
export const LEGAL_SOURCE_LOCALE = "fr";
