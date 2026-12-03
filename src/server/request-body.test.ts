import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { POST as broadcastTestRoute } from "@/app/api/admin/broadcasts/test/route";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as kycWebhookRoute } from "@/app/api/kyc/webhook/[provider]/route";
import { PUT as usernameRoute } from "@/app/api/me/username/route";
import { MAX_BODY, MAX_SELECTED, MAX_SUBJECT } from "./broadcasts";
import { prisma } from "./db";
import { MAX_DECRAFT_ITEMS } from "./decraft";
import { MAX_COMMENT, MAX_DESCRIPTION } from "./feature-requests";
import { BROADCAST_BODY_MAX_BYTES, JSON_BODY_MAX_BYTES, KYC_WEBHOOK_MAX_BYTES, readCappedBytes, readForm, readJson, readOptionalJson, readText } from "./request-body";
import { createSession } from "./session";
import { createUser } from "./users";

/*
 * Every JSON (or text, or URL-encoded) body is read capped: a declared Content-Length over the cap is refused unread, a
 * chunked body stops being read past it, and an honest body up to the cap reads as before.
 * Mirrored in rust/crates/platform/src/request_body.rs (unit tests) and rust/crates/server/tests/routes.rs.
 */

let sessionToken: string | undefined;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (sessionToken ? { value: sessionToken } : undefined) }) }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
const sent = vi.hoisted(() => [] as { to: string; subject: string }[]);
vi.mock("./mail", async (orig) => ({
  ...(await orig<typeof import("./mail")>()),
  sendMail: async (m: { to: string; subject: string }) => { sent.push(m); },
}));

const enc = new TextEncoder();
const req = (body: BodyInit | null, headers: Record<string, string> = {}, method = "POST") =>
  new Request("http://app.test/x", { method, body, headers: { "content-type": "application/json", ...headers }, duplex: "half" } as RequestInit);

/** A body that never ends (1 MiB chunks), sent without a Content-Length: only a capped reader answers it. */
function endless() {
  const chunk = new Uint8Array(1024 * 1024).fill(0x20);
  const pulled = { n: 0 };
  const stream = new ReadableStream<Uint8Array>({ pull(c) { pulled.n++; c.enqueue(chunk); } });
  return { stream, pulled };
}

/** A body whose stream fails if anything reads it. */
function untouchable() {
  return new ReadableStream<Uint8Array>({ pull() { throw new Error("the body was read"); } });
}

/** `json` padded with spaces to exactly `size` bytes (still the same JSON). */
const padded = (json: string, size: number) => json + " ".repeat(size - enc.encode(json).byteLength);

describe("readCappedBytes / readJson / readText / readForm", () => {
  it("refuses a declared Content-Length over the cap without reading the body", async () => {
    await expect(readJson(req(untouchable(), { "content-length": String(JSON_BODY_MAX_BYTES + 1) }))).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE", status: 413 });
    await expect(readCappedBytes(req(untouchable(), { "content-length": "12abc" }), 100)).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("stops reading a chunked body past the cap", async () => {
    const { stream, pulled } = endless();
    await expect(readJson(req(stream))).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE", status: 413 });
    expect(pulled.n).toBeLessThanOrEqual(2);
  });

  it("reads an honest body of exactly the cap, declared or chunked", async () => {
    const body = padded(JSON.stringify({ message: "é".repeat(1000) }), JSON_BODY_MAX_BYTES);
    expect(await readJson(req(body))).toEqual({ message: "é".repeat(1000) });
    const chunked = new ReadableStream<Uint8Array>({ start(c) { const b = enc.encode(body); c.enqueue(b.subarray(0, 1000)); c.enqueue(b.subarray(1000)); c.close(); } });
    expect(await readJson(req(chunked))).toEqual({ message: "é".repeat(1000) });
    await expect(readJson(req(body + " "))).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("answers a body that is not JSON with 400 INVALID_JSON; readOptionalJson reads it as {}", async () => {
    await expect(readJson(req("{nope"))).rejects.toMatchObject({ code: "INVALID_JSON", status: 400 });
    await expect(readJson(req(null))).rejects.toMatchObject({ code: "INVALID_JSON" });
    expect(await readOptionalJson(req(null))).toEqual({});
    expect(await readOptionalJson(req('{"note":"ok"}'))).toEqual({ note: "ok" });
    await expect(readOptionalJson(req(untouchable(), { "content-length": String(JSON_BODY_MAX_BYTES + 1) }))).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("decodes text as UTF-8 (BOM dropped) and URL-encoded forms like req.formData()", async () => {
    expect(await readText(req("﻿café"))).toBe("café");
    const form = await readForm(req("t=abc&x=1", { "content-type": "application/x-www-form-urlencoded" }));
    expect(form.get("t")).toBe("abc");
  });
});

describe("the caps are well above the largest honest payloads", () => {
  const bytes = (v: unknown) => enc.encode(JSON.stringify(v)).byteLength;
  const id = "c".repeat(25);

  it("default cap: long text fields, decraft lists", () => {
    // Every character 3 bytes in UTF-8 (€), the worst an honest text reaches.
    const longest = Math.max(
      bytes({ kind: "BUG", message: "€".repeat(2000), page: "/".repeat(200) }), // feedback (MAX_FEEDBACK)
      bytes({ body: "€".repeat(MAX_COMMENT), parentId: id }), // feature-request comment
      bytes({ status: "DONE", response: "€".repeat(1000) }), // admin answer to a feature request
      bytes({ items: Array.from({ length: MAX_DECRAFT_ITEMS }, () => ({ photoId: "p".repeat(40), count: MAX_DECRAFT_ITEMS })) }),
    );
    expect(longest).toBeLessThan(JSON_BODY_MAX_BYTES / 4);
    // The feature-request description travels in a multipart upload (its own cap), never here.
    expect(MAX_DESCRIPTION * 3).toBeLessThan(JSON_BODY_MAX_BYTES);
  });

  it("broadcasts: the longest email to the most selected members does not fit the default cap, and fits its own", () => {
    const largest = bytes({ subject: "€".repeat(MAX_SUBJECT), body: "€".repeat(MAX_BODY), audience: "SELECTED", userIds: Array.from({ length: MAX_SELECTED }, () => id) });
    expect(largest).toBeGreaterThan(JSON_BODY_MAX_BYTES);
    expect(largest).toBeLessThan(BROADCAST_BODY_MAX_BYTES / 2);
    // Even a body JSON escapes character by character (6 bytes each) fits.
    expect(bytes({ subject: "€".repeat(MAX_SUBJECT), body: "\u0001".repeat(MAX_BODY), audience: "SELECTED", userIds: Array.from({ length: MAX_SELECTED }, () => id) })).toBeLessThan(BROADCAST_BODY_MAX_BYTES);
  });
});

describe("routes", () => {
  beforeEach(async () => {
    await resetDb();
    sent.length = 0;
    sessionToken = undefined;
  });

  it("login: 413 for an oversized body, 400 for one that is not JSON (nothing else runs)", async () => {
    const big = await loginRoute(req(untouchable(), { "content-length": String(10 * 1024 * 1024) }), undefined as never);
    expect(big.status).toBe(413);
    expect(((await big.json()) as { error: { code: string; message: string } }).error).toMatchObject({ code: "PAYLOAD_TOO_LARGE", message: expect.any(String) });
    const bad = await loginRoute(req("not json"), undefined as never);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("INVALID_JSON");
  });

  it("a member route: a chunked body past the cap is cut off; an honest one goes through", async () => {
    const u = await createUser({ email: "m@test.local", username: "member", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() });
    await prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date() } });
    sessionToken = (await createSession(u.id)).token;
    const { stream, pulled } = endless();
    const res = await usernameRoute(req(stream, {}, "PUT"), undefined as never);
    expect(res.status).toBe(413);
    expect(pulled.n).toBeLessThanOrEqual(2);
    const ok = await usernameRoute(req(JSON.stringify({ username: "member2" }), {}, "PUT"), undefined as never);
    expect(ok.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).username).toBe("member2");
  });

  it("broadcast test: the largest honest draft goes through its larger cap", async () => {
    process.env.SUPER_ADMIN_EMAIL = "boss@test.local";
    try {
      const admin = await createUser({ email: "boss@test.local", username: "boss", ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() });
      await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN", emailVerifiedAt: new Date() } });
      sessionToken = (await createSession(admin.id)).token;
      const draft = JSON.stringify({ subject: "€".repeat(MAX_SUBJECT), body: "€".repeat(MAX_BODY), audience: "SELECTED", userIds: Array.from({ length: MAX_SELECTED }, (_, i) => `u${String(i).padStart(24, "0")}`) });
      expect(enc.encode(draft).byteLength).toBeGreaterThan(JSON_BODY_MAX_BYTES);
      const res = await broadcastTestRoute(req(draft), undefined as never);
      expect(res.status).toBe(200);
      expect(sent.map((m) => m.to)).toEqual(["boss@test.local"]);
      const big = await broadcastTestRoute(req(untouchable(), { "content-length": String(BROADCAST_BODY_MAX_BYTES + 1) }), undefined as never);
      expect(big.status).toBe(413);
    } finally {
      delete process.env.SUPER_ADMIN_EMAIL;
    }
  });

  it("KYC webhook: refused unread over its cap", async () => {
    const ctx = { params: Promise.resolve({ provider: "didit" }) } as never;
    const res = await kycWebhookRoute(req(untouchable(), { "content-length": String(KYC_WEBHOOK_MAX_BYTES + 1) }), ctx);
    expect(res.status).toBe(413);
  });
});

describe("no route reads a raw body", () => {
  /** Every route handler under src/app (API routes and the others). */
  function routes(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return routes(p);
      return /^route\.tsx?$/.test(e.name) ? [p] : [];
    });
  }

  it("uses src/server/request-body.ts (or upload-body.ts) instead of req.json()/text()/formData()/arrayBuffer()/blob()", () => {
    const app = path.join(__dirname, "../app");
    const found = routes(app);
    expect(found.length).toBeGreaterThan(50);
    const offenders = found.filter((f) => /\b(req|request)\s*\.\s*(json|text|formData|arrayBuffer|blob)\s*\(/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => path.relative(app, f))).toEqual([]);
  });
});
