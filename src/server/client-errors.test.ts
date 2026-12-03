import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { CLIENT_ERROR_MAX_BYTES } from "@/lib/client-errors";
import { POST } from "@/app/api/client-errors/route";
import { CLIENT_ERRORS_PER_IP, CLIENT_ERRORS_PER_SESSION, fingerprintOf, recordClientError } from "./client-errors";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { purgeExpiredData } from "./retention";
import { createSession } from "./session";
import { createUser } from "./users";

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.85 Safari/537.36";
let adminId: string;

beforeEach(async () => {
  await resetDb();
  adminId = (await createUser({ email: "a@test.local", username: "admin", withdrawalWaivedAt: new Date() })).id;
  await prisma.user.update({ where: { id: adminId }, data: { role: "ADMIN" } });
});
afterEach(() => vi.restoreAllMocks());

const report = (message = "TypeError: x is undefined", extra: Record<string, unknown> = {}) =>
  JSON.stringify({ kind: "error", message, frames: ["/_next/static/chunks/a.js:1:2"], path: "/fr/collection?reset=SECRET", ...extra });
const send = (body: BodyInit, headers: Record<string, string> = {}) =>
  POST(new Request("http://localhost/api/client-errors", {
    method: "POST", body, duplex: "half",
    headers: { "content-type": "text/plain;charset=UTF-8", "x-forwarded-for": "203.0.113.9", "user-agent": CHROME, origin: "http://localhost:3000", ...headers },
  } as RequestInit), undefined);
const on = () => setFlag(adminId, "clientErrors", true);

describe("POST /api/client-errors", () => {
  it("flag off (the default): 204, nothing counted, stored or logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await send(report())).status).toBe(204);
    expect(await prisma.clientError.count()).toBe(0);
    expect(await prisma.rateLimitHit.count()).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it("stores one reduced row per error and day: a storm only raises the count; one log line when new, then at 10", async () => {
    await on();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const user = await createUser({ email: "m@test.local", username: "member", withdrawalWaivedAt: new Date() });
    const { token } = await createSession(user.id);
    expect((await send(report("TypeError: x for lena@gmail.com"), { cookie: `oc_session=${token}` })).status).toBe(204);
    for (let i = 0; i < 9; i++) expect((await send(report("TypeError: x for lena@gmail.com"), { "x-forwarded-for": `198.51.100.${i}` })).status).toBe(204);
    const rows = await prisma.clientError.findMany();
    expect(rows).toHaveLength(1);
    const day = new Date().toISOString().slice(0, 10);
    expect(rows[0]).toMatchObject({
      kind: "error", message: "TypeError: x for <email>", frames: ["/_next/static/chunks/a.js:1:2"], path: "/fr/collection", browser: "Chrome 131", count: 10, signedInCount: 1,
    });
    expect(rows[0].day.toISOString().slice(0, 10)).toBe(day);
    expect(JSON.stringify(rows)).not.toMatch(/lena|SECRET|203\.0\.113|member|Linux/);
    const fp = rows[0].fingerprint;
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
    expect(warn.mock.calls.map((c) => c.join(" "))).toEqual([
      `[client-error] fp=${fp.slice(0, 8)} n=1 path=/fr/collection msg=TypeError: x for <email>`,
      `[client-error] fp=${fp.slice(0, 8)} n=10 path=/fr/collection msg=TypeError: x for <email>`,
    ]);
    // Another error: another row and its own line.
    await send(report("RangeError: y"), { "x-forwarded-for": "198.51.100.200" });
    expect(await prisma.clientError.count()).toBe(2);
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it("a new day starts a new row for the same error", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const e = { kind: "error" as const, message: "TypeError: x", frames: [], path: "/" };
    expect(await recordClientError(e, "Firefox 133", false, new Date("2026-12-01T23:59:00Z"))).toBe(1);
    expect(await recordClientError(e, "Firefox 133", false, new Date("2026-12-01T23:59:30Z"))).toBe(2);
    expect(await recordClientError(e, "Firefox 133", true, new Date("2026-12-02T00:00:10Z"))).toBe(1);
    const rows = await prisma.clientError.findMany({ orderBy: { day: "asc" } });
    expect(rows.map((r) => [r.day.toISOString().slice(0, 10), r.count, r.signedInCount, r.fingerprint === fingerprintOf(e)])).toEqual([["2026-12-01", 2, 0, true], ["2026-12-02", 1, 1, true]]);
    expect(rows[0].lastSeen.toISOString()).toBe("2026-12-01T23:59:30.000Z");
    expect(rows[0].firstSeen.toISOString()).toBe("2026-12-01T23:59:00.000Z");
  });

  it("refuses a body over 8 KiB, declared or streamed, before reading it", async () => {
    await on();
    const big = report("x".repeat(CLIENT_ERROR_MAX_BYTES));
    expect((await send(big)).status).toBe(413);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 12; i++) c.enqueue(new TextEncoder().encode("y".repeat(1024)));
        c.close();
      },
    });
    expect((await send(stream)).status).toBe(413);
    expect(await prisma.clientError.count()).toBe(0);
  });

  it("is rate-limited per address and per session", async () => {
    await on();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < CLIENT_ERRORS_PER_IP; i++) expect((await send(report(`E${String.fromCharCode(65 + (i % 26))}${i}`))).status).toBe(204);
    const limited = await send(report());
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe("RATE_LIMITED");
    expect((await send(report(), { "x-forwarded-for": "198.51.100.1" })).status).toBe(204);

    // One session hopping between addresses.
    const cookie = "oc_session=some-token";
    for (let i = 0; i < CLIENT_ERRORS_PER_SESSION; i++) expect((await send(report(), { cookie, "x-forwarded-for": `192.0.2.${i}` })).status).toBe(204);
    expect((await send(report(), { cookie, "x-forwarded-for": "192.0.2.250" })).status).toBe(429);
  });

  it("refuses another site (Origin check); answers 204 to a body that is not a report, storing nothing", async () => {
    await on();
    const res = await send(report(), { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("FORBIDDEN_ORIGIN");
    for (const body of ["garbage", "[]", JSON.stringify({ message: "" })]) expect((await send(body)).status).toBe(204);
    expect(await prisma.clientError.count()).toBe(0);
  });

  it("rows are purged 30 days after their last report", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const e = { kind: "error" as const, message: "TypeError: x", frames: [], path: "/" };
    await recordClientError(e, "Chrome 131", false, new Date(Date.now() - 31 * 86_400_000));
    await recordClientError(e, "Chrome 131", false, new Date(Date.now() - 29 * 86_400_000));
    const r = await purgeExpiredData({ dryRun: false });
    expect(r.counts.ClientError).toBe(1);
    expect(await prisma.clientError.count()).toBe(1);
  });
});
