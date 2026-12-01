import { LOCALE_REGISTRY, SOURCE_LOCALE, type LocaleDef } from "./locales";

export type Locale = (typeof LOCALE_REGISTRY)[number]["code"];
/** Every known language, offered or not yet (see `enabled` in locales.ts). */
export const LOCALES = LOCALE_REGISTRY.map((l) => l.code) as [Locale, ...Locale[]];
export const DEFAULT_LOCALE: Locale = SOURCE_LOCALE;
export const LOCALE_COOKIE = "oc_locale";

const byCode = new Map<string, LocaleDef>(LOCALE_REGISTRY.map((l) => [l.code, l]));
const field = <K extends keyof LocaleDef>(k: K) => Object.fromEntries(LOCALE_REGISTRY.map((l) => [l.code, l[k]])) as Record<Locale, LocaleDef[K]>;

export const LOCALE_LABELS = field("name");
/** Regional tag used by Intl to format dates, numbers and amounts in each language. */
export const LOCALE_FORMAT_TAGS = field("tag");

export const isLocale = (v: unknown): v is Locale => typeof v === "string" && byCode.has(v);

/** Narrows a stored string to a known locale. */
export const asLocale = (v: unknown): Locale => (isLocale(v) ? v : DEFAULT_LOCALE);

export const localeDef = (l: Locale): LocaleDef => byCode.get(l)!;

/** Languages offered whatever the feature flags say. A gated one joins them through `enabledLocales()` (server). */
export const STATIC_LOCALES: readonly Locale[] = LOCALE_REGISTRY.filter((l) => (l as LocaleDef).enabled === true).map((l) => l.code);

/** The offered languages, given the state of the feature flags. */
export function localesEnabledBy(flags: Partial<Record<string, boolean>>): Locale[] {
  return LOCALE_REGISTRY.filter((l) => {
    const gate = (l as LocaleDef).enabled;
    return gate === true || !!flags[gate.flag];
  }).map((l) => l.code);
}

/** True when some language waits on a flag: only then does resolving a locale need the flags. */
export const HAS_GATED_LOCALES = STATIC_LOCALES.length < LOCALE_REGISTRY.length;

/**
 * Best offered language for an `Accept-Language` header: entries by decreasing q (q=0 refused, ties keep their order),
 * each matched on its base language (`fr-CH` → `fr`). `*` and unknown languages are skipped. Null when none matches.
 */
export function negotiateLocale(header: string | null | undefined, enabled: readonly Locale[] = STATIC_LOCALES): Locale | null {
  if (!header) return null;
  const ranked = header.split(",").map((part, i) => {
    const [range, ...params] = part.trim().split(";");
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p);
      if (m) q = Number(m[1]);
    }
    return { base: range.trim().split("-")[0].toLowerCase(), q: Number.isFinite(q) ? q : 0, i };
  });
  ranked.sort((a, b) => b.q - a.q || a.i - b.i);
  for (const r of ranked) if (r.q > 0 && (enabled as readonly string[]).includes(r.base)) return r.base as Locale;
  return null;
}

/**
 * The language of a request: the visitor's explicit choice (the `oc_locale` cookie, if that language is offered), else
 * the browser's (`Accept-Language`), else English. Members get the cookie from their account when they sign in.
 */
export function resolveLocale(cookie: string | null | undefined, acceptLanguage: string | null | undefined, enabled: readonly Locale[] = STATIC_LOCALES): Locale {
  if (isLocale(cookie) && enabled.includes(cookie)) return cookie;
  return negotiateLocale(acceptLanguage, enabled) ?? DEFAULT_LOCALE;
}

/** True when a cookie value is a language on offer (else it is missing, unknown, or behind a flag now off). */
export const isOfferedLocale = (v: unknown, enabled: readonly Locale[] = STATIC_LOCALES): v is Locale => isLocale(v) && enabled.includes(v);

/**
 * The language of a signed-in member whose browser has no usable `oc_locale` cookie: the browser's (`Accept-Language`)
 * when it matches an offered language, else the account's, else English. Signing in (and `/api/me`) stores it in both
 * the cookie and `User.locale`, so a French browser stays French even if an older version reset the account to English.
 */
export function memberLocale(acceptLanguage: string | null | undefined, stored: string | null | undefined, enabled: readonly Locale[] = STATIC_LOCALES): Locale {
  return negotiateLocale(acceptLanguage, enabled) ?? (isOfferedLocale(stored, enabled) ? stored : DEFAULT_LOCALE);
}

/** The `oc_locale` value in a `Cookie` header: the first `oc_locale=` at the start or after a `;`. */
export function cookieLocale(cookieHeader: string | null | undefined): string | null {
  return /(?:^|;\s*)oc_locale=(\w+)/.exec(cookieHeader ?? "")?.[1] ?? null;
}

/** Public path of a page in a language: `/aide` → `/fr/aide`; `/` → `/fr`. */
export function localizedPath(locale: Locale, path: string): string {
  const prefix = localeDef(locale).prefix;
  if (!prefix) return path;
  return path === "/" ? prefix : `${prefix}${path}`;
}

/** Splits a URL path into its language prefix (null when there is none) and the path under it. */
export function splitLocalePrefix(pathname: string): { locale: Locale | null; path: string } {
  for (const l of LOCALE_REGISTRY) {
    const prefix = (l as LocaleDef).prefix;
    if (prefix && (pathname === prefix || pathname.startsWith(`${prefix}/`))) return { locale: l.code, path: pathname.slice(prefix.length) || "/" };
  }
  return { locale: null, path: pathname };
}

export type Vars = Record<string, string | number>;

/** Replaces `{name}` placeholders. */
export function interpolate(text: string, vars?: Vars) {
  return vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : text;
}
