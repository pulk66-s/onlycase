import type { MetadataRoute } from "next";
import { LEGAL_PAGES, TERMS_VERSION } from "@/lib/legal/company";
import { HOME_ALTERNATES, HOME_PATHS, SITE_URL } from "@/lib/site";

const abs = (path: string) => `${SITE_URL}${path === "/" ? "" : path}`;
const homeLanguages = Object.fromEntries(Object.entries(HOME_ALTERNATES).map(([l, p]) => [l, abs(p)]));

/** Every public, indexable page: everything else sits behind sign-in. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    ...Object.values(HOME_PATHS).map((p) => ({
      url: abs(p), changeFrequency: "weekly" as const, priority: 1, alternates: { languages: homeLanguages },
    })),
    ...LEGAL_PAGES.map((p) => ({
      url: abs(`/legal/${p.slug}`),
      lastModified: new Date(TERMS_VERSION),
      changeFrequency: "yearly" as const,
      priority: p.slug === "jeu-responsable" ? 0.5 : 0.3,
    })),
  ];
}
