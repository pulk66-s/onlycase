import { localizedPath, type Locale } from "@/i18n/config";

/**
 * The indexable public pages, as bare (English) paths: each one also exists under every offered language's prefix
 * (`/fr/aide`), with hreflang between them. Everything else is the app behind sign-in: bare paths only, never indexed.
 * Kept apart from site.ts so the proxy does not load the dictionaries.
 */
export const PUBLIC_PATH_PREFIXES = ["/aide", "/creators", "/legal"] as const;
export const isPublicPath = (path: string) => path === "/" || PUBLIC_PATH_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));

/**
 * A link in a language: a public page gets the language's prefix (`/aide` → `/fr/aide`, `/#auth` → `/fr#auth`), so a
 * page in French links to the French pages; app pages keep their bare path.
 */
export function localeHref(locale: Locale, href: string): string {
  const [, path, rest] = /^([^?#]*)(.*)$/.exec(href)!;
  return isPublicPath(path || "/") ? localizedPath(locale, path || "/") + rest : href;
}
