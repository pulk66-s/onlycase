import { describe, expect, it, vi } from "vitest";
import { createReporter, describe as describeError, isForeign, quickHash, sampleRateOf, type ReporterDeps } from "./client-error-report";
import { browserOf, checkFrames, clientErrorLogLine, logsAt, MESSAGE_MAX, parseClientError, reduceFrames, reducePath, scrubMessage } from "./client-errors";

const own = (h: string) => h === "onlycase.fr";

describe("scrubMessage", () => {
  it("removes emails, URLs, tokens and long numbers, keeps the error's words and short codes", () => {
    expect(scrubMessage("Cannot reach lena.martin@gmail.com via https://onlycase.fr/api/x?token=abc")).toBe("Cannot reach <email> via <url>");
    expect(scrubMessage("Invalid token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0 for c1x9k2m3n4b5v6c7x8z9")).toBe("Invalid token <token> for <token>");
    expect(scrubMessage("Card 4970 1012 3456 7890, amount 12.50, call 0612345678, at 1733140800000")).toBe("Card <n> <n> <n> <n>, amount <n>, call <n>, at <n>");
    expect(scrubMessage("Minified React error #418; visit https://react.dev/errors/418?args[]=x for the full message")).toBe("Minified React error #418; visit <url> for the full message");
    expect(scrubMessage("TypeError: Cannot read properties of undefined (reading 'getBoundingClientRect')")).toBe("TypeError: Cannot read properties of undefined (reading 'getBoundingClientRect')");
  });

  it("folds lines and control characters, cuts at MESSAGE_MAX, is idempotent, and refuses what is not a string", () => {
    expect(scrubMessage("a\nb\r\n\tc\u0000d e")).toBe("a b c d e");
    const long = scrubMessage("word ".repeat(500));
    expect([...long]).toHaveLength(MESSAGE_MAX);
    expect(long.endsWith("…")).toBe(true);
    for (const s of [long, "x@y.fr https://a.b/c 123456 abcdefghijklmnop12"]) expect(scrubMessage(scrubMessage(s))).toBe(scrubMessage(s));
    expect(scrubMessage(undefined)).toBe("");
    expect(scrubMessage({ toString: () => "x" })).toBe("");
  });
});

describe("frames", () => {
  const chrome = `TypeError: x is undefined
    at Collection (https://onlycase.fr/_next/static/chunks/app/page-3f2a.js?dpl=abc:1:2345)
    at https://onlycase.fr/_next/static/chunks/4bd1-9e8f.js:2:100
    at chrome-extension://abcdef/content.js:10:5
    at https://cdn.example/_next/static/chunks/x.js:1:1
    at https://onlycase.fr/fr/collection:3:4`;
  const firefox = "render@https://onlycase.fr/_next/static/chunks/main-1a2b.js:5:67\n@https://onlycase.fr/_next/static/chunks/x.js#frag:8:9";

  it("keeps only file:line:col of the site's own /_next/static chunks, without query, function or other origins", () => {
    expect(reduceFrames(chrome, own)).toEqual(["/_next/static/chunks/app/page-3f2a.js:1:2345", "/_next/static/chunks/4bd1-9e8f.js:2:100"]);
    expect(reduceFrames(firefox, own)).toEqual(["/_next/static/chunks/main-1a2b.js:5:67", "/_next/static/chunks/x.js:8:9"]);
    expect(reduceFrames(undefined, own)).toEqual([]);
    const many = Array.from({ length: 20 }, (_, i) => `at https://onlycase.fr/_next/static/chunks/${i}.js:1:1`).join("\n");
    expect(reduceFrames(many, own)).toHaveLength(8);
  });

  it("the server only accepts frames already in that form", () => {
    expect(checkFrames(["/_next/static/chunks/a.js:1:2", "/_next/static/chunks/a.js?x=1:1:2", "https://onlycase.fr/_next/static/a.js:1:2", "/api/me:1:1", 3, "/_next/static/../x.js:1:2"]))
      .toEqual(["/_next/static/chunks/a.js:1:2", "/_next/static/../x.js:1:2"]);
    expect(checkFrames("nope")).toEqual([]);
  });
});

describe("reducePath, browserOf", () => {
  it("path without query or fragment, token-like segments as :id", () => {
    expect(reducePath("/fr/collection?reset=SECRET#x")).toBe("/fr/collection");
    expect(reducePath("/verify/9f8e7d6c5b4a39281706/done")).toBe("/verify/:id/done");
    expect(reducePath("/creators/lena-martin-photography")).toBe("/creators/lena-martin-photography");
    expect(reducePath("/a b<script>")).toBe("/abscript");
    expect(reducePath("https://onlycase.fr/x")).toBe("none");
    expect(reducePath(undefined)).toBe("none");
    expect([...reducePath(`/${"a".repeat(500)}`)]).toHaveLength(121);
  });

  it("browser family and major version only", () => {
    const ua = {
      chrome: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.85 Safari/537.36",
      edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70",
      firefox: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
      safari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      samsung: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
      opera: "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0",
      ios_chrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
    };
    expect(Object.fromEntries(Object.entries(ua).map(([k, v]) => [k, browserOf(v)]))).toEqual({
      chrome: "Chrome 131", edge: "Edge 131", firefox: "Firefox 133", safari: "Safari 18", samsung: "Samsung 27", opera: "Opera 115", ios_chrome: "Chrome 131",
    });
    expect(browserOf("curl/8.5.0")).toBe("other");
    expect(browserOf(null)).toBe("other");
  });
});

describe("parseClientError, log line", () => {
  it("reduces whatever the browser sent, and refuses what is not a report", () => {
    const body = JSON.stringify({ kind: "rejection", message: "Failed for a@b.fr", frames: ["/_next/static/chunks/a.js:1:2", "evil"], path: "/fr/x?token=1", userId: "u1", email: "a@b.fr" });
    expect(parseClientError(body)).toEqual({ kind: "rejection", message: "Failed for <email>", frames: ["/_next/static/chunks/a.js:1:2"], path: "/fr/x" });
    expect(parseClientError(JSON.stringify({ kind: "weird", message: "x" }))?.kind).toBe("error");
    for (const bad of ["", "nope", "null", "[]", "42", JSON.stringify({ message: "" }), JSON.stringify({ message: 3 })]) expect(parseClientError(bad), bad).toBeNull();
  });

  it("one compact line, 8 hex of fingerprint; logged when new and at each power of ten", () => {
    expect(clientErrorLogLine("0123456789abcdef", 1, { path: "/fr/collection", message: "TypeError: x" })).toBe("[client-error] fp=01234567 n=1 path=/fr/collection msg=TypeError: x");
    expect([1, 2, 9, 10, 11, 100, 1000, 1001].filter(logsAt)).toEqual([1, 10, 100, 1000]);
  });
});

describe("browser reporter", () => {
  const storage = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  const setup = (over: Partial<ReporterDeps> = {}) => {
    const sent: string[] = [];
    const flagOn = vi.fn(async () => true);
    const deps: ReporterDeps = { sampleRate: 1, random: () => 0.5, storage: storage(), host: "onlycase.fr", path: () => "/fr/collection", flagOn, send: (b) => void sent.push(b), ...over };
    return { r: createReporter(deps), sent, flagOn, deps };
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const err = (msg: string) => Object.assign(new TypeError(msg), { stack: `TypeError: ${msg}\n    at f (https://onlycase.fr/_next/static/chunks/a.js?v=1:1:2)` });

  it("sends a reduced report once the flag is read on, then each distinct error once per tab", async () => {
    const { r, sent, flagOn, deps } = setup();
    expect(r.report("error", err("x is undefined for a@b.fr"))).toEqual({ kind: "error", message: "TypeError: x is undefined for <email>", frames: ["/_next/static/chunks/a.js:1:2"], path: "/fr/collection" });
    r.report("error", err("x is undefined for a@b.fr"));
    r.report("rejection", "plain string");
    await flush();
    expect(sent.map((s) => JSON.parse(s).message)).toEqual(["TypeError: x is undefined for <email>", "plain string"]);
    expect(flagOn).toHaveBeenCalledTimes(1);
    // Same tab, next page load (same sessionStorage): the error already sent stays quiet.
    const again = createReporter({ ...deps, send: (b) => void sent.push(b) });
    expect(again.report("error", err("x is undefined for a@b.fr"))).toBeNull();
  });

  it("nothing is sent while the flag is off, nor read before an error", async () => {
    const { r, sent, flagOn } = setup({ flagOn: vi.fn(async () => false) });
    expect(flagOn).not.toHaveBeenCalled();
    r.report("error", err("a"));
    await flush();
    expect(sent).toEqual([]);
    const failing = setup({ flagOn: () => Promise.reject(new Error("offline")) });
    failing.r.report("error", err("b"));
    await flush();
    expect(failing.sent).toEqual([]);
  });

  it("at most 5 reports per page load", async () => {
    const { r, sent } = setup();
    for (let i = 0; i < 12; i++) r.report("error", err(`e${String.fromCharCode(97 + i)}`));
    await flush();
    expect(sent).toHaveLength(5);
  });

  it("samples 1 in N page loads, decided once", async () => {
    expect(setup({ sampleRate: 4, random: () => 0.3 }).r.sampled).toBe(false);
    const kept = setup({ sampleRate: 4, random: () => 0.2 });
    expect(kept.r.sampled).toBe(true);
    const dropped = setup({ sampleRate: 4, random: () => 0.9 });
    expect(dropped.r.report("error", err("x"))).toBeNull();
    expect([sampleRateOf(undefined), sampleRateOf("10"), sampleRateOf("0"), sampleRateOf("x"), sampleRateOf("2.5")]).toEqual([1, 10, 1, 1, 1]);
  });

  it("drops noise and other origins' errors; storage failures never throw", async () => {
    const { r } = setup();
    expect(r.report("error", "Script error.")).toBeNull();
    expect(r.report("rejection", Object.assign(new Error("aborted"), { name: "AbortError" }))).toBeNull();
    expect(r.report("error", "ResizeObserver loop completed with undelivered notifications.")).toBeNull();
    expect(r.report("error", new Error("ext"), "chrome-extension://abc/content.js")).toBeNull();
    expect(r.report("error", Object.assign(new Error("cdn"), { stack: "Error: cdn\n at https://cdn.example/x.js:1:1" }))).toBeNull();
    expect(isForeign("https://onlycase.fr/fr", undefined, "onlycase.fr")).toBe(false);
    const broken = setup({ storage: { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } } });
    expect(broken.r.report("error", err("still sent"))).not.toBeNull();
    expect(describeError(null).message).toBe("Non-Error null thrown");
    expect(quickHash("a")).toMatch(/^[0-9a-f]{8}$/);
  });
});
