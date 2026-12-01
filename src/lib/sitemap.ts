import type { MetadataRoute } from "next";
import { DEFAULT_LOCALE, localizedPath, STATIC_LOCALES, type Locale } from "@/i18n/config";
import { LATEST_TERMS_VERSION, LEGAL_PAGES } from "@/lib/legal/company";
import { SITE_URL } from "@/lib/site";

const abs = (path: string) => `${SITE_URL}${path === "/" ? "" : path}`;

type Entry = Omit<MetadataRoute.Sitemap[number], "url" | "alternates">;

/**
 * Every public, indexable page (app/sitemap.ts), once per offered language (`enabled`: a language behind a flag that is
 * off is never listed), each entry linking its other languages with hreflang, `x-default` being the English one.
 * Everything else sits behind sign-in. Demo creators are left out.
 */
export function buildSitemap(creators: { handle: string; demo: boolean; updatedAt: Date }[], enabled: readonly Locale[] = STATIC_LOCALES): MetadataRoute.Sitemap {
  const page = (path: string, entry: Entry) => {
    const languages = Object.fromEntries([...enabled.map((l) => [l, abs(localizedPath(l, path))]), ["x-default", abs(localizedPath(DEFAULT_LOCALE, path))]]);
    return enabled.map((l) => ({ url: abs(localizedPath(l, path)), ...entry, alternates: { languages } }));
  };
  return [
    ...page("/", { changeFrequency: "weekly", priority: 1 }),
    ...page("/creators", { changeFrequency: "daily", priority: 0.8 }),
    ...page("/aide", { changeFrequency: "monthly", priority: 0.6 }),
    ...creators.filter((c) => !c.demo).flatMap((c) => page(`/creators/${c.handle}`, { lastModified: c.updatedAt, changeFrequency: "weekly", priority: 0.7 })),
    ...LEGAL_PAGES.flatMap((p) => page(`/legal/${p.slug}`, {
      lastModified: new Date(LATEST_TERMS_VERSION),
      changeFrequency: "yearly",
      priority: p.slug === "jeu-responsable" ? 0.5 : 0.3,
    })),
  ];
}
