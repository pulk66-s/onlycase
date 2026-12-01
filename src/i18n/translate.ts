import { DEFAULT_LOCALE, interpolate, LOCALE_FORMAT_TAGS, type Locale, type Vars } from "./config";
import { es } from "./es";
import { fr } from "./fr";

/**
 * The source language is English and the English text is the key: `t("Open a case")`. A locale without an entry
 * for a key falls back to the English text, so a missing translation never breaks a screen.
 * Dynamic values go through `{placeholders}`: `t("{n} photos", { n: 3 })`; the French entry keeps the same placeholders.
 * One dictionary per language of the registry (locales.ts); English has none.
 */
export const DICTIONARIES: Record<Locale, Record<string, string>> = { en: {}, fr, es };

export function translate(locale: Locale, key: string, vars?: Vars) {
  return interpolate(DICTIONARIES[locale ?? DEFAULT_LOCALE]?.[key] ?? key, vars);
}

/** The English forms of a counted text: `{ one, other }`, or one string when English does not change ("{n} missing"). */
export type PluralForms = string | { one: string; other: string };

/** Separator of a category-specific key: `"{n} missing|one"` holds the French singular when English has one form. */
export const PLURAL_SEPARATOR = "|";

const rules = new Map<string, Intl.PluralRules>();
/** CLDR plural category of `n` in a language: "one", "other", and "few", "many"… where the language has them. */
export function pluralCategory(locale: Locale, n: number): Intl.LDMLPluralRule {
  const tag = LOCALE_FORMAT_TAGS[locale] ?? "en";
  let r = rules.get(tag);
  if (!r) rules.set(tag, (r = new Intl.PluralRules(tag)));
  return r.select(n);
}

/**
 * A counted text, `{n}` filled with `n`: `plural("fr", 0, { one: "{n} photo", other: "{n} photos" })` → "0 photo".
 * The language's plural rules pick the form (French puts 0 and 1 in the singular). The dictionary entry is, in order:
 * `<other form>|<category>` (for a language with more forms than English, or when English has a single form),
 * then the translation of the English form of the same category (`one` → `one`, any other → `other`),
 * then, untranslated, the English form English would use.
 */
export function plural(locale: Locale, n: number, forms: PluralForms, vars?: Vars) {
  const { one, other } = typeof forms === "string" ? { one: forms, other: forms } : forms;
  const dict = DICTIONARIES[locale] ?? {};
  let cat = pluralCategory(locale, n);
  // A `one` form that spells the number out ("1 comment" next to "{n} comments") only fits 1: French 0 takes `other`.
  if (cat === "one" && n !== 1 && !one.includes("{n}") && other.includes("{n}")) cat = "other";
  const text = dict[`${other}${PLURAL_SEPARATOR}${cat}`] ?? dict[cat === "one" ? one : other] ?? (pluralCategory(DEFAULT_LOCALE, n) === "one" ? one : other);
  return interpolate(text, { n, ...vars });
}

export type TFunction = ((key: string, vars?: Vars) => string) & {
  /** `t.plural(n, { one: "{n} photo", other: "{n} photos" })`, see `plural`. */
  plural: (n: number, forms: PluralForms, vars?: Vars) => string;
};
export const translator = (locale: Locale): TFunction =>
  Object.assign((key: string, vars?: Vars) => translate(locale, key, vars), { plural: (n: number, forms: PluralForms, vars?: Vars) => plural(locale, n, forms, vars) });
