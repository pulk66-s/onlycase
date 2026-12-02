import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { CSP_REPORT_MAX_BYTES } from "@/lib/csp-report";
import { POST } from "@/app/api/csp-report/route";
import { CSP_REPORTS_PER_WINDOW, cspLogLines } from "./csp-report";
import { prisma } from "./db";

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

const report = (blocked = "inline") => JSON.stringify({
  "csp-report": { "document-uri": "https://onlycase.fr/aide?token=SECRET", "effective-directive": "script-src-elem", "blocked-uri": blocked, "script-sample": "SAMPLE" },
});
const send = (body: BodyInit, headers: Record<string, string> = {}) =>
  POST(new Request("http://localhost/api/csp-report", { method: "POST", body, headers: { "content-type": "application/csp-report", "x-forwarded-for": "203.0.113.9", ...headers }, duplex: "half" } as RequestInit));

describe("POST /api/csp-report", () => {
  it("logs one redacted line per violation and answers 204, whatever the Origin", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await send(report("https://evil.example/x.js?k=SECRET"), { origin: "null" })).status).toBe(204);
    const batch = JSON.stringify([{ type: "csp-violation", url: "https://onlycase.fr/", body: { documentURL: "https://onlycase.fr/demo?x=SECRET", effectiveDirective: "img-src", blockedURL: "data:image/png;base64,AAAA" } }]);
    expect((await send(batch, { "content-type": "application/reports+json", origin: "https://elsewhere.example" })).status).toBe(204);
    expect(warn.mock.calls.map((c) => c.join(" "))).toEqual([
      "[csp] report script-src-elem blocked=https://evil.example path=/aide",
      "[csp] report img-src blocked=data: path=/demo",
    ]);
  });

  it("logs at most 10 lines of a batch", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const one = { type: "csp-violation", body: { documentURL: "https://onlycase.fr/", effectiveDirective: "script-src", blockedURL: "inline" } };
    expect((await send(JSON.stringify(Array(25).fill(one)), { "content-type": "application/reports+json" })).status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(11);
    expect(warn.mock.calls[10][0]).toBe("[csp] 15 more in the same batch");
  });

  it("refuses a body over the cap, declared or streamed, without logging it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const big = report("x".repeat(CSP_REPORT_MAX_BYTES));
    expect((await send(big)).status).toBe(413);
    // No Content-Length: a stream that only turns out too big while read.
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode("y".repeat(1024)));
        c.close();
      },
    });
    expect((await send(stream)).status).toBe(413);
    expect(warn).not.toHaveBeenCalled();
  });

  it("is rate-limited per address", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < CSP_REPORTS_PER_WINDOW; i++) expect((await send(report())).status).toBe(204);
    expect((await send(report())).status).toBe(429);
    expect((await send(report(), { "x-forwarded-for": "198.51.100.1" })).status).toBe(204);
  });

  it("answers 204 to a body that is not a report or only known noise, logging nothing and never reaching the database", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const noise = (sample: string) => JSON.stringify({ "csp-report": { "document-uri": "https://onlycase.fr/fr/aide", "effective-directive": "script-src-elem", "blocked-uri": "inline", "script-sample": sample } });
    for (const body of ["garbage", "[]", noise("$RB=[];$RV=function(a){$RT=performance"), noise("self.__next_f.push([1,\"1:I[2"), noise('(globalThis["TURBOPACK"] || (globalThis')]) {
      expect((await send(body)).status).toBe(204);
    }
    // Even once the address is rate-limited: noise never counts nor is counted.
    for (let i = 0; i < CSP_REPORTS_PER_WINDOW; i++) await prisma.rateLimitHit.create({ data: { key: "csp-report:203.0.113.9" } });
    expect((await send(noise("$RB=[];$RV=function(a)"))).status).toBe(204);
    expect(await prisma.rateLimitHit.count()).toBe(CSP_REPORTS_PER_WINDOW);
    expect(warn).not.toHaveBeenCalled();
  });

  it("answers 400 when the client goes away mid-body", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("{"));
        c.error(new Error("aborted"));
      },
    });
    expect((await send(stream)).status).toBe(400);
  });

  it("caps the log lines of a batch at 10, then counts the rest", () => {
    const v = { directive: "script-src", blocked: "inline", path: "/", disposition: "report" };
    expect(cspLogLines(Array(12).fill(v))).toEqual([...Array(10).fill("[csp] report script-src blocked=inline path=/"), "[csp] 2 more in the same batch"]);
    expect(cspLogLines([])).toEqual([]);
  });
});
