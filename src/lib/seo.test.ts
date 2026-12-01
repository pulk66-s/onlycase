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
  it("lists both home pages linked with hreflang, the creators (demo ones left out), the help guide and every legal page", () => {
    expect(entries.map((e) => e.url)).toEqual([
      SITE_URL, `${SITE_URL}/fr`, `${SITE_URL}/creators`, `${SITE_URL}/aide`, `${SITE_URL}/creators/lena`, ...LEGAL_PAGES.map((p) => `${SITE_URL}/legal/${p.slug}`),
    ]);
    for (const home of entries.slice(0, 2)) {
      expect(home.alternates?.languages).toEqual({ en: SITE_URL, fr: `${SITE_URL}/fr`, "x-default": SITE_URL });
    }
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
