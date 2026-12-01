import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { matchHas, prepareDestination } from "next/dist/shared/lib/router/utils/prepare-destination";
import { describe, expect, it } from "vitest";
import { LOCALE_COOKIE } from "@/i18n/config";
import type { LocaleDef } from "@/i18n/locales";
import { firstOfferedLanguagePattern, localeRewrites, type LocaleRewrite } from "@/i18n/rewrites";
import nextConfig from "../../next.config";

/**
 * Runs the `beforeFiles` rewrites the way Next's router does (server/lib/router-utils/resolve-routes.ts, with the
 * matchers of filesystem.ts): every entry in order, each one against the path the previous ones left, `has` / `missing`
 * through Next's own `matchHas`. Returns the path and query the page is rendered with.
 */
function serve(rules: LocaleRewrite[], url: string, headers: Record<string, string> = {}) {
  const parsed = new URL(url, "http://app.test");
  let pathname = parsed.pathname;
  const query: Record<string, string> = Object.fromEntries(parsed.searchParams);
  const req = { headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) };
  for (const rule of rules) {
    let params = getPathMatch(rule.source, { strict: true, removeUnnamedParams: true })(pathname) as Record<string, unknown> | false;
    if (params && (rule.has || rule.missing)) {
      const hasParams = matchHas(req as never, query, rule.has as never, rule.missing as never);
      params = hasParams ? Object.assign(params, hasParams) : false;
    }
    if (!params) continue;
    const { parsedDestination } = prepareDestination({ appendParamsToQuery: true, destination: rule.destination, params: params as never, query: query as never });
    pathname = parsedDestination.pathname!;
    Object.assign(query, parsedDestination.query);
  }
  const search = new URLSearchParams(query).toString();
  return pathname + (search ? `?${search}` : "");
}

const rules = localeRewrites();
const at = (url: string, headers?: Record<string, string>) => serve(rules, url, headers);

describe("locale rewrites (next.config.ts beforeFiles)", () => {
  it("are what next.config.ts serves, before the file system", async () => {
    expect(await nextConfig.rewrites!()).toEqual({ beforeFiles: rules, afterFiles: [], fallback: [] });
  });

  it("are generated from the registry, cookie first, then the browser, then English", () => {
    // Spanish (behind `lang_es`) gets no rewrite of its own, but `/es/…` is never taken for a bare path.
    const page = "/:path((?!(?:en|fr|es|api|_next|icon|apple-icon|manifest|sitemap|robots|opengraph-image)(?:/|$))[^.]+)";
    const fr = firstOfferedLanguagePattern("fr", ["en", "fr"]);
    const browser = {
      has: [{ type: "header", key: "accept-language", value: fr }],
      missing: [{ type: "cookie", key: "oc_locale", value: "(?:en|fr)" }, { type: "cookie", key: "oc_session" }],
    };
    expect(rules).toEqual([
      { source: "/", destination: "/en", has: [{ type: "cookie", key: "oc_locale", value: "en" }] },
      { source: page, destination: "/en/:path", has: [{ type: "cookie", key: "oc_locale", value: "en" }] },
      { source: "/", destination: "/fr", has: [{ type: "cookie", key: "oc_locale", value: "fr" }] },
      { source: page, destination: "/fr/:path", has: [{ type: "cookie", key: "oc_locale", value: "fr" }] },
      { source: "/", destination: "/fr", ...browser },
      { source: page, destination: "/fr/:path", ...browser },
      { source: "/", destination: "/en" },
      { source: page, destination: "/en/:path" },
    ]);
    expect(LOCALE_COOKIE).toBe("oc_locale");
  });

  it("serve a bare path in English by default, query kept", () => {
    expect(at("/")).toBe("/en");
    expect(at("/aide")).toBe("/en/aide");
    expect(at("/creators/lena?x=1")).toBe("/en/creators/lena?x=1");
    expect(at("/demo")).toBe("/en/demo");
    expect(at("/fresh")).toBe("/en/fresh");
    expect(at("/iconic")).toBe("/en/iconic");
  });

  it("follow the oc_locale cookie, whatever the browser or the session", () => {
    expect(at("/", { cookie: "oc_locale=fr" })).toBe("/fr");
    expect(at("/legal/cgu", { cookie: "a=1; oc_locale=fr", "accept-language": "en" })).toBe("/fr/legal/cgu");
    expect(at("/aide", { cookie: "oc_locale=en", "accept-language": "fr" })).toBe("/en/aide");
    expect(at("/demo", { cookie: "oc_session=abc; oc_locale=fr" })).toBe("/fr/demo");
  });

  it("follow the browser's first offered language for a visitor without a language cookie", () => {
    for (const al of ["fr", "fr-FR,fr;q=0.9,en;q=0.8", " FR-ch", "de-DE,de;q=0.9,fr;q=0.8,en;q=0.7", "*, fr", "english, fr"]) expect(at("/aide", { "accept-language": al }), al).toBe("/fr/aide");
    for (const al of ["en", "en-GB,fr;q=0.9", "de", "fri", "", "de, en, fr"]) expect(at("/aide", { "accept-language": al }), al).toBe("/en/aide");
  });

  it("skip a language refused with q=0 (RFC 9110: not acceptable)", () => {
    for (const al of ["fr;q=0", "fr;q=0.0", "fr-FR;q=0.00", "FR;Q=0.000", "fr; q = 0 ", "fr;q=0.", "fr;q=0;x=1", "fr;q=0, en", "de, fr-CA;q=0,fr;q=0"]) {
      expect(at("/aide", { "accept-language": al }), al).toBe("/en/aide");
    }
    // Only a zero q-value refuses; a refused entry, French or English, is skipped and the next one decides.
    for (const al of ["fr;q=0.001", "fr;q=0.5", "fr;q=1", "fr;q=0.01, en", "en;q=0, fr", "fr;q=0, fr-CH", "en-GB;q=0.0,de,fr;q=0.1"]) {
      expect(at("/aide", { "accept-language": al }), al).toBe("/fr/aide");
    }
  });

  it("keep a signed-in member without a language cookie on English, whatever the browser says", () => {
    expect(at("/", { cookie: "oc_session=x", "accept-language": "fr" })).toBe("/en");
  });

  it("ignore a cookie naming a language not on offer (stale), as the server does", () => {
    expect(at("/", { cookie: "oc_locale=de", "accept-language": "fr" })).toBe("/fr");
    expect(at("/", { cookie: "oc_locale=de" })).toBe("/en");
  });

  it("leave alone language prefixes, the API, Next's assets, files and generated metadata", () => {
    for (const p of ["/fr", "/fr/aide", "/en", "/en/aide", "/api/flags", "/api", "/_next/static/chunks/a.js", "/favicon.ico", "/sitemap.xml", "/robots.txt", "/manifest.webmanifest", "/icon", "/apple-icon", "/icon/small", "/opengraph-image", "/file.svg", "/creators/a.b"]) {
      expect(at(p, { cookie: "oc_locale=fr" }), p).toBe(p);
      expect(at(p), p).toBe(p);
    }
  });

  it("rewrite once: a path they made is never rewritten again", () => {
    expect(serve([...rules, ...rules], "/aide", { cookie: "oc_locale=fr" })).toBe("/fr/aide");
  });

  it("only send bare paths to the languages offered whatever the flags", () => {
    const registry = [
      { code: "en", tag: "en-GB", name: "English", prefix: "", ogLocale: "en_GB", enabled: true, legalValidated: true },
      { code: "fr", tag: "fr-FR", name: "Français", prefix: "/fr", ogLocale: "fr_FR", enabled: true, legalValidated: true },
      { code: "es", tag: "es-ES", name: "Español", prefix: "/es", ogLocale: "es_ES", enabled: { flag: "x" as never }, legalValidated: false },
    ] satisfies LocaleDef[];
    const gated = localeRewrites(registry, "en");
    expect(gated.map((r) => r.destination)).not.toContain("/es");
    expect(serve(gated, "/es/aide")).toBe("/es/aide");
    expect(serve(gated, "/aide", { cookie: "oc_locale=es", "accept-language": "es, fr" })).toBe("/fr/aide");
  });

  it("stay fast on a long hostile Accept-Language", () => {
    const start = performance.now();
    expect(at("/", { "accept-language": `${" ,".repeat(4000)} x` })).toBe("/en");
    expect(at("/", { "accept-language": `${"de;q=0.1,".repeat(1000)}fr` })).toBe("/fr");
    expect(performance.now() - start).toBeLessThan(500);
    // Refused entries and zero-looking q-values: every lookahead stays inside its own entry.
    const re = new RegExp(`^${firstOfferedLanguagePattern("fr", ["en", "fr"])}$`);
    const hostile = ["fr;q=0,".repeat(20_000) + "x", "en;q=0.0 ;q=0,".repeat(10_000) + "de", `fr${";q=0.".repeat(20_000)}1`, `fr;q=0.${"0".repeat(100_000)}1`, `fr${"; ".repeat(50_000)}`, `${"fr;q=0 ".repeat(10_000)},fr;q=0`];
    for (const v of hostile) {
      const t = performance.now();
      re.test(v);
      expect(performance.now() - t, v.slice(0, 20)).toBeLessThan(200);
    }
  });
});

describe("redirects of the old preview images (next.config.ts)", () => {
  it("send /opengraph-image and /fr/opengraph-image, the addresses before app/[lang], to their language's card (308)", async () => {
    const redirects = await nextConfig.redirects!();
    const target = (path: string) => {
      const r = redirects.find((x) => !x.has && getPathMatch(x.source, { strict: true })(path));
      return r && { destination: r.destination, permanent: "permanent" in r && r.permanent };
    };
    expect(target("/opengraph-image")).toEqual({ destination: "/en/opengraph-image/card", permanent: true });
    expect(target("/fr/opengraph-image")).toEqual({ destination: "/fr/opengraph-image/card", permanent: true });
    for (const p of ["/en/opengraph-image/card", "/fr/opengraph-image/card", "/opengraph-image/card", "/es/opengraph-image"]) expect(target(p), p).toBeUndefined();
  });
});
