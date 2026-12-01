import * as staticInfo from "next/dist/build/analysis/get-page-static-info";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { config, proxy } from "@/proxy";

/** Next's own reading of `config.matcher` (not in its type declarations). */
const { getMiddlewareMatchers } = staticInfo as unknown as { getMiddlewareMatchers: (matcher: unknown, nextConfig: unknown) => { regexp: string }[] };

/** What the proxy answers: a redirect, a 404, or the request let through. Never a rewrite. */
async function route(path: string, headers: Record<string, string> = {}) {
  const res = await proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));
  expect(res.headers.get("x-middleware-rewrite")).toBeNull();
  const location = res.headers.get("location");
  if (location) return { redirect: new URL(location).pathname + new URL(location).search, status: res.status };
  if (res.status === 404) return { status: 404 };
  return { next: true };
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
    vi.resetModules();
    vi.doMock("@/i18n/locales", async (orig) => {
      const real = await orig<typeof import("@/i18n/locales")>();
      const es = { code: "es", tag: "es-ES", name: "Español", prefix: "/es", ogLocale: "es_ES", enabled: { flag: "x" }, legalValidated: false };
      return { ...real, LOCALE_REGISTRY: [...real.LOCALE_REGISTRY, es] };
    });
    vi.doMock("@/server/locales", () => ({ enabledLocales: async () => ["en", "fr"] }));
    try {
      const gated = (await import("@/proxy")).proxy;
      for (const p of ["/es", "/es/aide", "/es/opengraph-image/card"]) {
        const res = await gated(new NextRequest(`http://localhost:3000${p}`));
        expect([p, res.status, res.headers.get("x-middleware-rewrite"), res.headers.get("location")]).toEqual([p, 404, null, null]);
      }
      expect((await gated(new NextRequest("http://localhost:3000/fr/aide"))).headers.get("x-middleware-next")).toBe("1");
    } finally {
      vi.doUnmock("@/i18n/locales");
      vi.doUnmock("@/server/locales");
      vi.resetModules();
    }
  });

  it("runs only on two-letter first segments", () => {
    const res = getMiddlewareMatchers(config.matcher, {}).map((m) => new RegExp(m.regexp));
    const runs = (p: string) => res.some((re) => re.test(p));
    expect(["/fr", "/fr/aide", "/en", "/en/aide", "/fr/opengraph-image/card", "/de/aide"].filter((p) => !runs(p))).toEqual([]);
    expect(["/", "/aide", "/demo", "/fresh", "/api/me", "/_next/static/a.js", "/favicon.ico", "/icon"].filter(runs)).toEqual([]);
  });
});
