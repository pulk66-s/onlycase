import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import robots from "@/app/robots";
import { buildSitemap } from "@/lib/sitemap";
import { Landing } from "@/components/landing";
import { LEGAL_PAGES } from "@/lib/legal/company";
import { SITE_URL } from "@/lib/site";

describe("sitemap", () => {
  const updatedAt = new Date("2026-10-16");
  const entries = buildSitemap([{ handle: "lena", demo: false, updatedAt }, { handle: "bot", demo: true, updatedAt }]);
  const both = (path: string) => [`${SITE_URL}${path}`, `${SITE_URL}/fr${path}`];
  it("lists every public page in both languages: home, creators (demo ones left out), help guide, legal pages", () => {
    expect(entries.map((e) => e.url)).toEqual([
      SITE_URL, `${SITE_URL}/fr`, ...both("/creators"), ...both("/aide"), ...both("/creators/lena"), ...LEGAL_PAGES.flatMap((p) => both(`/legal/${p.slug}`)),
    ]);
  });
  it("links each page to its other language with hreflang, x-default being the English one", () => {
    for (const home of entries.slice(0, 2)) {
      expect(home.alternates?.languages).toEqual({ en: SITE_URL, fr: `${SITE_URL}/fr`, "x-default": SITE_URL });
    }
    expect(entries.find((e) => e.url === `${SITE_URL}/fr/aide`)?.alternates?.languages).toEqual({ en: `${SITE_URL}/aide`, fr: `${SITE_URL}/fr/aide`, "x-default": `${SITE_URL}/aide` });
  });
  it("never lists a language that is not on offer", () => {
    const englishOnly = buildSitemap([], ["en"]);
    expect(englishOnly.every((e) => !e.url.includes("/fr"))).toBe(true);
    expect(englishOnly[0].alternates?.languages).toEqual({ en: SITE_URL, "x-default": SITE_URL });
  });
  it("lists Spanish, with hreflang, only once `lang_es` puts it on offer", () => {
    expect(entries.some((e) => e.url.includes("/es"))).toBe(false);
    const withSpanish = buildSitemap([], ["en", "fr", "es"]);
    expect(withSpanish.slice(0, 3).map((e) => e.url)).toEqual([SITE_URL, `${SITE_URL}/fr`, `${SITE_URL}/es`]);
    expect(withSpanish.find((e) => e.url === `${SITE_URL}/es/aide`)?.alternates?.languages).toEqual({ en: `${SITE_URL}/aide`, fr: `${SITE_URL}/fr/aide`, es: `${SITE_URL}/es/aide`, "x-default": `${SITE_URL}/aide` });
  });
});

describe("robots", () => {
  it("lets crawlers in, keeps them out of the API and points to the sitemap", () => {
    const r = robots();
    expect(r.rules).toEqual({ userAgent: "*", allow: "/", disallow: "/api/" });
    expect(r.sitemap).toBe(`${SITE_URL}/sitemap.xml`);
  });
});

describe("landing", () => {
  const text = (locale: "en" | "fr") => {
    const html = renderToStaticMarkup(createElement(Landing, { locale }));
    return html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, "\n");
  };

  it("has a single h1 and valid structured data", () => {
    const html = renderToStaticMarkup(createElement(Landing, { locale: "fr" }));
    expect(html.match(/<h1/g)).toHaveLength(1);
    const ld = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1]);
    const faq = ld["@graph"].find((n: { "@type": string }) => n["@type"] === "FAQPage");
    expect(faq.mainEntity[0].name).toBe("Qu'est-ce qu'OnlyCase ?");
  });

  it("is fully translated in French: no English sentence is left", () => {
    const en = new Set(text("en").split("\n").map((s) => s.trim()).filter((s) => s.split(" ").length > 2));
    const leftovers = text("fr").split("\n").map((s) => s.trim()).filter((s) => en.has(s) && s !== "OnlyCase in English");
    expect(leftovers).toEqual([]);
  });
});
