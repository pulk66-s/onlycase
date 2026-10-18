import type { MetadataRoute } from "next";
import { LEGAL_PAGES, TERMS_VERSION } from "@/lib/legal/company";
import { HOME_ALTERNATES, HOME_PATHS, SITE_URL } from "@/lib/site";

const abs = (path: string) => `${SITE_URL}${path === "/" ? "" : path}`;
const homeLanguages = Object.fromEntries(Object.entries(HOME_ALTERNATES).map(([l, p]) => [l, abs(p)]));

/** Every public, indexable page (app/sitemap.ts): everything else sits behind sign-in. Demo creators are left out. */
export function buildSitemap(creators: { handle: string; demo: boolean; updatedAt: Date }[]): MetadataRoute.Sitemap {
  return [
    ...Object.values(HOME_PATHS).map((p) => ({
      url: abs(p), changeFrequency: "weekly" as const, priority: 1, alternates: { languages: homeLanguages },
    })),
    { url: abs("/creators"), changeFrequency: "daily" as const, priority: 0.8 },
    { url: abs("/aide"), changeFrequency: "monthly" as const, priority: 0.6 },
    ...creators.filter((c) => !c.demo).map((c) => ({
      url: abs(`/creators/${c.handle}`), lastModified: c.updatedAt, changeFrequency: "weekly" as const, priority: 0.7,
    })),
    ...LEGAL_PAGES.map((p) => ({
      url: abs(`/legal/${p.slug}`),
      lastModified: new Date(TERMS_VERSION),
      changeFrequency: "yearly" as const,
      priority: p.slug === "jeu-responsable" ? 0.5 : 0.3,
    })),
  ];
}
