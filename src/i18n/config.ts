export const LOCALES = ["en", "fr"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "oc_locale";
export const LOCALE_LABELS: Record<Locale, string> = { en: "English", fr: "Français" };
/** Regional tag used by Intl to format dates, numbers and amounts in each language. */
export const LOCALE_FORMAT_TAGS: Record<Locale, string> = { en: "en-GB", fr: "fr-FR" };

export const isLocale = (v: unknown): v is Locale => typeof v === "string" && (LOCALES as readonly string[]).includes(v);

/** Narrows a stored string to a supported locale. */
export const asLocale = (v: unknown): Locale => (isLocale(v) ? v : DEFAULT_LOCALE);

export type Vars = Record<string, string | number>;

/** Replaces `{name}` placeholders. */
export function interpolate(text: string, vars?: Vars) {
  return vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : text;
}
