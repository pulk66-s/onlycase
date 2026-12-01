import type { Metadata } from "next";
import type { Locale } from "@/i18n/config";

export const SITE_NAME = "OnlyCase";

/** Public origin of the site, without a trailing slash: canonical URLs, sitemap, Open Graph. Read at build time for static metadata. */
export const SITE_URL = (process.env.APP_URL ?? "https://onlycase.fr").replace(/\/$/, "");

/**
 * Indexable home page of each language. The app itself keeps the language in a cookie, which crawlers never send:
 * these URLs give every language its own address so search engines can index and serve both (hreflang).
 */
export const HOME_PATHS: Record<Locale, string> = { en: "/", fr: "/fr" };

/** `alternates.languages` for the home pages, `x-default` being the English one. */
export const HOME_ALTERNATES = { en: HOME_PATHS.en, fr: HOME_PATHS.fr, "x-default": HOME_PATHS.en };

/** Search titles and descriptions of the home page, kept within what results pages display (~60 / ~155 characters). */
export const HOME_SEO: Record<Locale, { title: string; description: string }> = {
  en: {
    title: "OnlyCase · Open photo cases from your favourite creators",
    description: "Open cases, collect exclusive photos from creators and complete their series. 5 rarities, provably fair draws, trading and spending limits. 18+.",
  },
  fr: {
    title: "OnlyCase · Ouvrez des caisses photo de vos créateurs préférés",
    description: "Ouvrez des caisses, collectionnez les photos exclusives de vos créateurs et complétez leurs séries. 5 raretés, tirages vérifiables, échanges. 18+.",
  },
};

/**
 * A page that sets `openGraph` or `twitter` replaces the parent's object instead of merging with it:
 * spread these so the brand, the card type and the default preview image are kept.
 */
export const OPEN_GRAPH = { type: "website", siteName: SITE_NAME, images: ["/opengraph-image"] } satisfies Metadata["openGraph"];
export const TWITTER = { card: "summary_large_image", images: ["/opengraph-image"] } satisfies Metadata["twitter"];
