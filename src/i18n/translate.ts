import { DEFAULT_LOCALE, interpolate, type Locale, type Vars } from "./config";
import { fr } from "./fr";

/**
 * The source language is English and the English text is the key: `t("Open a case")`. A locale without an entry
 * for a key falls back to the English text, so a missing translation never breaks a screen.
 * Dynamic values go through `{placeholders}`: `t("{n} photos", { n: 3 })`; the French entry keeps the same placeholders.
 */
const DICTIONARIES: Record<Locale, Record<string, string>> = { en: {}, fr };

export function translate(locale: Locale, key: string, vars?: Vars) {
  return interpolate(DICTIONARIES[locale ?? DEFAULT_LOCALE]?.[key] ?? key, vars);
}

export type TFunction = (key: string, vars?: Vars) => string;
export const translator = (locale: Locale): TFunction => (key, vars) => translate(locale, key, vars);
