import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, proxy } from "@/proxy";

/** Where the proxy sends a request: rewritten to an inner path, redirected, or let through as it is. */
async function route(path: string, headers: Record<string, string> = {}) {
  const res = await proxy(new NextRequest(`http://app.test${path}`, { headers }));
  const rewrite = res.headers.get("x-middleware-rewrite");
  if (rewrite) return { rewrite: new URL(rewrite).pathname + new URL(rewrite).search, vary: res.headers.get("vary") };
  const location = res.headers.get("location");
  if (location) return { redirect: new URL(location).pathname + new URL(location).search, status: res.status };
  return { next: true };
}

describe("proxy: no loop on the standalone server's second pass", () => {
  // `node server.js` (production) runs a rewritten request through the proxy again with its new path; `next start` does not.
  // That second pass must go straight on, or `/` → `/en` → 308 `/` loops forever (deploy run 46652877646 rolled back).
  const cases: [string, Record<string, string>][] = [
    ["/", {}], ["/aide", {}], ["/?x=1", {}], ["/demo", {}], ["/legal/cgu", {}], ["/creators/lena", {}],
    ["/", { "accept-language": "fr" }], ["/aide", { cookie: "oc_locale=fr" }], ["/de/aide", {}], ["/fr", {}],
  ];
  it.each(cases)("%s: a rewrite is marked, and its second pass is served as it is", async (path, headers) => {
    const res = await proxy(new NextRequest(`http://app.test${path}`, { headers }));
    const target = res.headers.get("x-middleware-rewrite");
    if (!target) return; // served as it is on the first pass (e.g. /fr): nothing to replay
    expect(res.headers.get("x-middleware-request-x-oc-locale-rewritten")).toBe("1");
    const url = new URL(target);
    const second = await proxy(new NextRequest(`http://app.test${url.pathname}${url.search}`, { headers: { ...headers, "x-oc-locale-rewritten": "1" } }));
    expect(second.headers.get("location")).toBeNull();
    expect(second.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("redirects keep the request's own origin (no foreign host from Host / x-forwarded-*)", async () => {
    const res = await proxy(new NextRequest("http://127.0.0.1:3000/en/aide"));
    expect(res.status).toBe(308);
    const location = new URL(res.headers.get("location")!);
    // NextURL may spell the loopback « localhost »; what matters is the request's own port and path, never another host.
    expect(["127.0.0.1:3000", "localhost:3000"]).toContain(location.host);
    expect(location.pathname).toBe("/aide");
  });
});

describe("proxy: every page under its language", () => {
  it("rewrites a bare path to the visitor's language: cookie, else Accept-Language, else English", async () => {
    expect(await route("/", { "accept-language": "fr-FR,fr;q=0.9" })).toEqual({ rewrite: "/fr", vary: "Cookie, Accept-Language" });
    expect(await route("/aide?x=1", { "accept-language": "en-US" })).toEqual({ rewrite: "/en/aide?x=1", vary: "Cookie, Accept-Language" });
    expect(await route("/creators/lena", { cookie: "oc_locale=fr", "accept-language": "en" })).toMatchObject({ rewrite: "/fr/creators/lena" });
    expect(await route("/demo")).toMatchObject({ rewrite: "/en/demo" });
  });

  it("keeps a signed-in member without a language cookie on English, whatever the browser says", async () => {
    expect(await route("/", { cookie: "oc_session=abc", "accept-language": "fr" })).toMatchObject({ rewrite: "/en" });
    expect(await route("/", { cookie: "oc_session=abc; oc_locale=fr" })).toMatchObject({ rewrite: "/fr" });
  });

  it("serves a prefixed public page in its language, whatever the cookie", async () => {
    expect(await route("/fr", { cookie: "oc_locale=en" })).toEqual({ next: true });
    expect(await route("/fr/legal/cgu")).toEqual({ next: true });
  });

  it("sends a prefixed app page and the English prefix to the bare path", async () => {
    expect(await route("/fr/demo")).toEqual({ redirect: "/demo", status: 307 });
    expect(await route("/en/aide?q=1")).toEqual({ redirect: "/aide?q=1", status: 308 });
    expect(await route("/en")).toEqual({ redirect: "/", status: 308 });
  });

  it("serves the preview images of offered languages as they are", async () => {
    expect(await route("/fr/opengraph-image/card")).toEqual({ next: true });
    expect(await route("/en/opengraph-image/card")).toEqual({ next: true });
  });

  it("skips only whole generated-file segments, not pages that start like them", () => {
    const re = new RegExp(`^${config.matcher[0]}$`);
    expect(["/icon", "/apple-icon", "/opengraph-image", "/robots.txt", "/api/me", "/_next/x"].map((p) => re.test(p))).toEqual([false, false, false, false, false, false]);
    expect(["/iconic", "/sitemapping", "/", "/fr/aide"].map((p) => re.test(p))).toEqual([true, true, true, true]);
  });

  it("does not take a look-alike for a prefix", async () => {
    expect(await route("/fresh")).toMatchObject({ rewrite: "/en/fresh" });
  });
});
