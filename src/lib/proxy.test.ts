import * as staticInfo from "next/dist/build/analysis/get-page-static-info";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOCALE_REGISTRY, type LocaleDef } from "@/i18n/locales";
import { firstOfferedLanguagePattern } from "@/i18n/rewrites";
import { config, proxy } from "@/proxy";

/** Next's own reading of `config.matcher` (not in its type declarations). */
type Condition = { type: string; key: string; value?: string };
const { getMiddlewareMatchers } = staticInfo as unknown as { getMiddlewareMatchers: (matcher: unknown, nextConfig: unknown) => { regexp: string; has?: Condition[]; missing?: Condition[] }[] };

/** What the proxy answers: a redirect, a 404, or the request let through. Never a rewrite. */
async function route(path: string, headers: Record<string, string> = {}) {
  const res = await proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));
  expect(res.headers.get("x-middleware-rewrite")).toBeNull();
  const location = res.headers.get("location");
  if (location) return { redirect: new URL(location).pathname + new URL(location).search, status: res.status };
  if (res.status === 404) return { status: 404 };
  return { next: true };
}

/** The languages on offer, as `enabledLocales()` reads them from the flags: Spanish (`lang_es`) off unless a test says. */
const state = vi.hoisted(() => ({ offered: ["en", "fr"], calls: 0, fail: false }));
vi.mock("@/server/locales", () => ({
  enabledLocales: async () => {
    state.calls++;
    if (state.fail) throw new Error("database unreachable");
    return state.offered;
  },
}));
/** The `dsa` flag (off by default), as `isEnabled("dsa")` reads it. */
const dsa = vi.hoisted(() => ({ on: false, fail: false, calls: 0 }));
vi.mock("@/server/flags", () => ({
  isEnabled: async (key: string) => {
    dsa.calls++;
    if (dsa.fail) throw new Error("database unreachable");
    return key === "dsa" && dsa.on;
  },
}));
beforeEach(() => { state.offered = ["en", "fr"]; state.calls = 0; state.fail = false; dsa.on = false; dsa.fail = false; dsa.calls = 0; });
/** The proxy, with these languages on offer. */
async function withOffered(offered: string[]) {
  state.offered = offered;
  return proxy;
}

describe("proxy: language prefixes only", () => {
  it("never rewrites a bare path: next.config.ts does", async () => {
    expect(await route("/", { "accept-language": "fr" })).toEqual({ next: true });
    expect(await route("/aide", { cookie: "oc_locale=fr" })).toEqual({ next: true });
  });

  it("serves a prefixed public page in its language, whatever the cookie", async () => {
    expect(await route("/fr", { cookie: "oc_locale=en" })).toEqual({ next: true });
    expect(await route("/fr/legal/cgu")).toEqual({ next: true });
    expect(await route("/fr/creators/lena")).toEqual({ next: true });
  });

  it("sends a prefixed app page and the English prefix to the bare path, query kept, on the same origin", async () => {
    expect(await route("/fr/demo")).toEqual({ redirect: "/demo", status: 307 });
    expect(await route("/en/aide?q=1")).toEqual({ redirect: "/aide?q=1", status: 308 });
    expect(await route("/en")).toEqual({ redirect: "/", status: 308 });
    const res = await proxy(new NextRequest("http://localhost:3000/en/aide", { headers: { host: "onlycase.fr", "x-forwarded-proto": "https" } }));
    expect(new URL(res.headers.get("location")!).host).toBe("localhost:3000");
  });

  it("serves the preview images of offered languages as they are", async () => {
    expect(await route("/fr/opengraph-image/card")).toEqual({ next: true });
    expect(await route("/en/opengraph-image/card")).toEqual({ next: true });
  });

  it("lets an unknown two-letter segment through, to the rewrites and the not-found page", async () => {
    expect(await route("/de/aide")).toEqual({ next: true });
    expect(await route("/fresh")).toEqual({ next: true });
  });

  it("answers a plain 404 for the prefix of a language whose flag is off", async () => {
    // Spanish waits on `lang_es` (src/i18n/locales.ts), off here.
    const gated = await withOffered(["en", "fr"]);
    for (const p of ["/es", "/es/aide", "/es/opengraph-image/card"]) {
      const res = await gated(new NextRequest(`http://localhost:3000${p}`));
      expect([p, res.status, res.headers.get("x-middleware-rewrite"), res.headers.get("location")]).toEqual([p, 404, null, null]);
    }
    expect((await gated(new NextRequest("http://localhost:3000/fr/aide"))).headers.get("x-middleware-next")).toBe("1");
  });

  it("runs its language rules only on two-letter first segments, and on bare public pages for a visitor who may want a gated language", () => {
    const all = getMiddlewareMatchers(config.matcher, {});
    const res = all.filter((m) => !m.has && !m.missing).map((m) => new RegExp(m.regexp));
    const runs = (p: string) => res.some((re) => re.test(p));
    expect(["/fr", "/fr/aide", "/en", "/en/aide", "/fr/opengraph-image/card", "/de/aide"].filter((p) => !runs(p))).toEqual([]);
    expect(["/", "/aide", "/demo", "/fresh", "/api/me", "/_next/static/a.js", "/favicon.ico", "/icon"].filter(runs)).toEqual([]);
  });
});

describe("proxy: Spanish behind `lang_es` on bare paths (redirects only, never a rewrite)", () => {
  const go = async (proxyFn: typeof proxy, path: string, headers: Record<string, string> = {}) => {
    const res = await proxyFn(new NextRequest(`http://localhost:3000${path}`, { headers }));
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    const location = res.headers.get("location");
    return location ? { redirect: new URL(location).pathname + new URL(location).search, status: res.status, cache: res.headers.get("cache-control") } : res.status === 404 ? { status: 404 } : { next: true };
  };

  it("on: a bare public page goes to its /es address for an es cookie, or a Spanish browser without a session", async () => {
    const p = await withOffered(["en", "fr", "es"]);
    expect(await go(p, "/", { cookie: "oc_locale=es" })).toEqual({ redirect: "/es", status: 307, cache: "private, no-store" });
    expect(await go(p, "/aide?q=1", { cookie: "oc_session=x; oc_locale=es" })).toMatchObject({ redirect: "/es/aide?q=1", status: 307 });
    expect(await go(p, "/legal/cgu", { "accept-language": "es-ES,es;q=0.9,en;q=0.8" })).toMatchObject({ redirect: "/es/legal/cgu" });
    expect(await go(p, "/creators/lena", { "accept-language": "de, es;q=0.8" })).toMatchObject({ redirect: "/es/creators/lena" });
    // Served by the rewrites: an app page (no /es address), a French browser, a member without the cookie.
    expect(await go(p, "/demo", { cookie: "oc_locale=es" })).toEqual({ next: true });
    expect(await go(p, "/", { "accept-language": "fr, es;q=0.5" })).toEqual({ next: true });
    expect(await go(p, "/", { cookie: "oc_session=x", "accept-language": "es" })).toEqual({ next: true });
    expect(await go(p, "/es/aide", { cookie: "oc_locale=es" })).toEqual({ next: true });
  });

  it("off (the default): nothing goes to Spanish, /es answers 404", async () => {
    const p = await withOffered(["en", "fr"]);
    expect(await go(p, "/", { cookie: "oc_locale=es" })).toEqual({ next: true });
    expect(await go(p, "/aide", { "accept-language": "es-ES,es;q=0.9" })).toEqual({ next: true });
    expect(await go(p, "/es", { cookie: "oc_locale=es" })).toEqual({ status: 404 });
  });

  it("runs on bare paths only for the gated languages of the registry, and only on public pages", () => {
    const gatedMatchers = getMiddlewareMatchers(config.matcher, {}).filter((m) => m.has);
    expect(gatedMatchers).toHaveLength(2);
    const gated = LOCALE_REGISTRY.filter((l) => (l as LocaleDef).enabled !== true).map((l) => l.code);
    const always = LOCALE_REGISTRY.filter((l) => (l as LocaleDef).enabled === true).map((l) => l.code);
    expect(gatedMatchers.flatMap((m) => m.has!.filter((h) => h.type === "cookie").map((h) => h.value))).toEqual(gated);
    expect(gatedMatchers.flatMap((m) => m.missing ?? []).find((c) => c.key === "oc_locale")?.value).toBe(`(?:${always.join("|")})`);
    for (const m of gatedMatchers) {
      const re = new RegExp(m.regexp);
      expect(["/", "/aide", "/creators/lena", "/legal/cgu", "/index.rsc"].filter((p) => !re.test(p))).toEqual([]);
      expect(["/demo", "/aidex", "/api/me", "/_next/static/a.js", "/favicon.ico", "/es/aide"].filter((p) => re.test(p))).toEqual([]);
    }
  });

  const header = () => getMiddlewareMatchers(config.matcher, {}).find((m) => m.has?.some((h) => h.type === "header"))!.has![0].value!;

  it("runs for a browser only when Spanish is its first offered language, like the bare-path rewrites", async () => {
    const lists = (v: string) => new RegExp(`^${header()}$`).test(v);
    expect(["es", "es-ES,es;q=0.9", "de;q=0.9,ES", "de-DE, es-MX;q=0.8", " es , fr"].filter((v) => !lists(v))).toEqual([]);
    // An English or French visitor whose browser also lists Spanish, Spanish refused with q=0, look-alikes.
    expect(["fr", "en-US,en", "fr,en;q=0.8,es;q=0.5", "en, es", "es;q=0, fr", "es-ES;q=0.0", "es;Q = 0.000 ;x=1", "est", "pt-BR, des"].filter(lists)).toEqual([]);
    // A language refused with q=0 is skipped like any other: the next one decides.
    expect(["fr;q=0, es", "en-GB;q=0.00,es-MX;q=0.5", "es;q=0,es-MX"].filter((v) => !lists(v))).toEqual([]);
    // The proxy decides with the same rule (first offered language listed, q=0 skipped).
    const p = await withOffered(["en", "fr", "es"]);
    for (const v of ["de, es;q=0.8", "fr;q=0, es", "en;q=0.0,es-MX"]) expect([v, await go(p, "/aide", { "accept-language": v })]).toEqual([v, expect.objectContaining({ redirect: "/es/aide" })]);
    for (const v of ["es;q=0, fr", "fr, es", "en-GB,es;q=0.9", "es;q=0.000"]) expect([v, await go(p, "/aide", { "accept-language": v })]).toEqual([v, { next: true }]);
  });

  it("matches the browser with the bare-path rewrites' own pattern", () => {
    const offered = LOCALE_REGISTRY.map((l) => l.code);
    const gated = LOCALE_REGISTRY.filter((l) => (l as LocaleDef).enabled !== true).map((l) => l.code);
    expect(gated).toEqual(["es"]);
    expect(header()).toBe(firstOfferedLanguagePattern("es", offered));
  });

  it("matches a long hostile Accept-Language in linear time (no catastrophic backtracking)", () => {
    const re = new RegExp(`^${header()}$`);
    for (const v of ["de-DE,".repeat(20_000) + "x", "a".repeat(100_000), "de;q=0.5 ".repeat(10_000) + ",es;q=0", ",".repeat(50_000) + "e", "fr;q=0,".repeat(20_000) + "x", `es${";q=0.".repeat(20_000)}1`, `es;q=0.${"0".repeat(100_000)}1`, `fr${"; ".repeat(50_000)}`]) {
      const t = performance.now();
      re.test(v);
      expect(performance.now() - t).toBeLessThan(200);
    }
  });

  it("serves English and French prefixes without reading the flags, and treats Spanish as off when they cannot be read", async () => {
    state.calls = 0;
    for (const p of ["/fr/aide", "/fr", "/en/aide", "/fr/opengraph-image/card", "/fr/demo"]) await go(proxy, p);
    expect(state.calls).toBe(0);
    state.fail = true;
    state.offered = ["en", "fr", "es"];
    expect(await go(proxy, "/fr/aide")).toEqual({ next: true });
    expect(await go(proxy, "/es")).toEqual({ status: 404 });
    expect(await go(proxy, "/es/aide")).toEqual({ status: 404 });
    expect(await go(proxy, "/", { cookie: "oc_locale=es" })).toEqual({ next: true });
    expect(await go(proxy, "/aide", { "accept-language": "es" })).toEqual({ next: true });
  });

  it("sends the root's RSC payload (/index) of a Spanish visitor to /es too", async () => {
    const p = await withOffered(["en", "fr", "es"]);
    expect(await go(p, "/index", { cookie: "oc_locale=es" })).toMatchObject({ redirect: "/es", status: 307 });
  });
});

describe("proxy: report-only CSP with a nonce on every page", () => {
  const cspMatcher = () => getMiddlewareMatchers(config.matcher, {}).find((m) => !m.has && m.missing)!;

  it("runs on pages, not on the API, Next's files, files with an extension, icons, nor RSC requests", () => {
    const m = cspMatcher();
    const re = new RegExp(m.regexp);
    expect(["/", "/aide", "/demo", "/demo/gacha", "/creators/lena", "/legal/cgu", "/fr/aide", "/fresh", "/apifoo"].filter((p) => !re.test(p))).toEqual([]);
    expect(["/api", "/api/me", "/api/csp-report", "/_next/static/a.js", "/_next/image", "/favicon.ico", "/sitemap.xml", "/robots.txt", "/manifest.webmanifest", "/icon", "/apple-icon"].filter((p) => re.test(p))).toEqual([]);
    expect(m.missing!.map((c) => c.key)).toEqual(["rsc"]);
  });

  it("puts a fresh nonce in the request (for Next) and the same policy on the response; drops a CSP the client sent", async () => {
    const policies: string[] = [];
    for (const path of ["/", "/aide", "/fr/aide", "/demo"]) {
      const res = await proxy(new NextRequest(`http://localhost:3000${path}`, { headers: { "content-security-policy": "script-src 'nonce-attacker'" } }));
      expect(res.headers.get("x-middleware-next")).toBe("1");
      const policy = res.headers.get("content-security-policy-report-only")!;
      expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]{22}==' 'sha256-/);
      expect(policy.split("; ").find((d) => d.startsWith("script-src "))).not.toContain("unsafe-inline");
      expect(policy).toContain("report-uri /api/csp-report; report-to csp-endpoint");
      expect(res.headers.get("x-middleware-request-content-security-policy-report-only")).toBe(policy);
      expect(res.headers.get("x-middleware-request-content-security-policy")).toBeNull();
      policies.push(policy);
    }
    expect(new Set(policies.map((p) => p.match(/'nonce-([^']+)'/)![1])).size).toBe(4);
  });

  it("puts no CSP (nor nonce) on what its language matchers let through but is no HTML page: RSC requests, preview images", async () => {
    // An RSC fetch is told by Sec-Fetch-Dest (Next strips the RSC header before the proxy; checked on the built server).
    for (const [p, headers] of [["/fr/aide", { "sec-fetch-dest": "empty" }], ["/fr/opengraph-image/card", {}], ["/en/opengraph-image/card", {}]] as [string, Record<string, string>][]) {
      const res = await proxy(new NextRequest(`http://localhost:3000${p}`, { headers }));
      expect([p, res.headers.get("x-middleware-next"), res.headers.get("content-security-policy-report-only"), res.headers.get("x-middleware-request-content-security-policy-report-only")]).toEqual([p, "1", null, null]);
    }
    // A page load (Sec-Fetch-Dest: document), or a request without the header (curl), is a page: header set.
    for (const headers of [{ "sec-fetch-dest": "document" }, {}, { "next-router-prefetch": "1" }] as Record<string, string>[]) {
      const res = await proxy(new NextRequest("http://localhost:3000/fr/aide", { headers }));
      expect(res.headers.get("content-security-policy-report-only")).toContain("'nonce-");
    }
  });

  it("puts no CSP on its redirects and 404s", async () => {
    for (const p of ["/en/aide", "/fr/demo", "/es"]) {
      const res = await proxy(new NextRequest(`http://localhost:3000${p}`));
      expect([p, res.headers.get("content-security-policy-report-only")]).toEqual([p, null]);
    }
  });

  it("reads no flag for a bare page of a visitor who cannot want a gated language", async () => {
    state.offered = ["en", "fr", "es"];
    const cases: [string, Record<string, string>][] = [
      ["/", {}],
      ["/aide", { "accept-language": "fr" }],
      ["/demo", { cookie: "oc_locale=es" }],
      ["/aide", { cookie: "oc_locale=fr", "accept-language": "es" }],
      ["/aide", { cookie: "oc_session=x", "accept-language": "es" }],
    ];
    for (const [path, headers] of cases) expect(await route(path, headers)).toEqual({ next: true });
    // `/demo` with an es cookie: the old matcher (public pages only) never ran the proxy there; the language rules now
    // see it and stop at `isPublicPath`, before reading the flags.
    expect(state.calls).toBe(0);
  });
});

describe("proxy: the DSA pages behind the `dsa` flag", () => {
  it("off (the default), or flags unreadable: /dsa and /dsa/complaint answer a plain 404", async () => {
    expect(await route("/dsa")).toEqual({ status: 404 });
    expect(await route("/dsa/complaint?s=x&t=y")).toEqual({ status: 404 });
    dsa.on = true;
    dsa.fail = true;
    expect(await route("/dsa")).toEqual({ status: 404 });
  });

  it("on: the pages are served; /fr/dsa still goes to the bare path (an app page)", async () => {
    dsa.on = true;
    expect(await route("/dsa")).toEqual({ next: true });
    expect(await route("/dsa/complaint")).toEqual({ next: true });
    expect(await route("/fr/dsa")).toEqual({ redirect: "/dsa", status: 307 });
  });

  it("reads the flag only for the DSA paths", async () => {
    await route("/aide");
    await route("/dsavoir");
    expect(dsa.calls).toBe(0);
  });
});
