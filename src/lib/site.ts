import type { Metadata } from "next";
import { DEFAULT_LOCALE, localeDef, localizedPath, STATIC_LOCALES, type Locale } from "@/i18n/config";
import { translate } from "@/i18n/translate";

export const SITE_NAME = "OnlyCase";

/** Public origin of the site, without a trailing slash: canonical URLs, sitemap, Open Graph. Read at build time for static metadata. */
export const SITE_URL = (process.env.APP_URL ?? "https://onlycase.fr").replace(/\/$/, "");

export { isPublicPath, PUBLIC_PATH_PREFIXES } from "./public-paths";

/** Home page of each language: `/` (English, x-default), `/fr`… */
export const homePath = (locale: Locale) => localizedPath(locale, "/");

/**
 * `alternates` of a public page in a language: its canonical URL in that language, and hreflang to the same page in
 * every offered language, `x-default` being the English one at the bare path.
 */
export function localeAlternates(locale: Locale, path: string, enabled: readonly Locale[] = STATIC_LOCALES): { canonical: string; languages: Record<string, string> } {
  const languages: Record<string, string> = Object.fromEntries(enabled.map((l) => [l, localizedPath(l, path)]));
  languages["x-default"] = localizedPath(DEFAULT_LOCALE, path);
  return { canonical: localizedPath(locale, path), languages };
}

/** Link preview image of a language (app/[lang]/opengraph-image.tsx, image id "card"). */
export const ogImage = (locale: Locale) => [`/${locale}/opengraph-image/card`];

/** Open Graph locale and preview image of a page, and its other languages. */
export const ogLocales = (locale: Locale, enabled: readonly Locale[] = STATIC_LOCALES) => ({
  images: ogImage(locale),
  locale: localeDef(locale).ogLocale,
  alternateLocale: enabled.filter((l) => l !== locale).map((l) => localeDef(l).ogLocale),
});

/** English search title and description of the home page; each language translates them (~60 / ~155 characters). */
const HOME_TITLE = "OnlyCase · Open photo cases from your favourite creators";
const HOME_DESCRIPTION = "Open cases, collect exclusive photos from creators and complete their series. 5 rarities, provably fair draws, trading and spending limits. 18+.";
export const homeSeo = (locale: Locale) => ({ title: translate(locale, HOME_TITLE), description: translate(locale, HOME_DESCRIPTION) });

/**
 * A page that sets `openGraph` or `twitter` replaces the parent's object instead of merging with it:
 * spread these so the brand and the card type are kept, with `ogLocales` / `ogImage` for the preview image in the
 * page's language (the image file of app/[lang] is not inherited by a page that sets its own `openGraph`).
 */
export const OPEN_GRAPH = { type: "website", siteName: SITE_NAME } satisfies Metadata["openGraph"];
export const TWITTER = { card: "summary_large_image" } satisfies Metadata["twitter"];
