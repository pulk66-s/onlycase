import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The request the code under test sees through next/headers (getCurrentUser). */
const request = vi.hoisted(() => ({ cookies: new Map<string, string>(), headers: new Headers() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (request.cookies.has(k) ? { name: k, value: request.cookies.get(k) } : undefined), set: () => {} }),
  headers: async () => request.headers,
}));
import { resetDb } from "../../test/db";
import { getCurrentUser, SESSION_COOKIE } from "./auth";
import { clientOf, recordConnection } from "./connection-log";
import { prisma } from "./db";
import { createDemoSeries } from "./demo";
import { setFlag } from "./flags";
import { ageOkWhere, memberRulesOf, rememberCountry } from "./jurisdiction";
import { getProfile } from "./profile";
import { createPurchase } from "./purchases";
import { setClientSeed } from "./seeds";
import { createSession } from "./session";
import { createUser } from "./users";

beforeEach(resetDb);
afterEach(() => vi.unstubAllEnvs());

const admin = async () => (await prisma.user.create({ data: { email: "admin@x.fr", username: "admin", role: "ADMIN" } })).id;

/** A member who ticked the adult box at sign-up, age not verified, withdrawal not waived, seen in `first` then `last`. */
async function member(name: string, first: string | null, last: string | null = first) {
  const { id } = await createUser({ email: `${name}@x.test`, username: name });
  await prisma.user.update({ where: { id }, data: { adultDeclaredAt: new Date(), firstCountry: first, lastCountry: last } });
  await setClientSeed(id, `${name}-seed`);
  return id;
}

const buy = (userId: string) => createPurchase({ userId, caseSlug: "golden-hour", quantity: 1, idempotencyKey: randomUUID(), provider: "mock" });

describe("rules by country", () => {
  it("changes nothing while the flag is off: everybody gets the French rules", async () => {
    await createDemoSeries();
    const br = await member("brazil", "BR");
    await expect(buy(br)).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
    expect(await memberRulesOf(br)).toMatchObject({ ageCheck: "verified", withdrawalWaiver: true, frenchCancellation: true });
    expect(await getProfile(br)).toMatchObject({ ageCheck: "verified", withdrawalWaived: false });
  });

  it("outside the EU, the adult box is enough and no withdrawal waiver is asked", async () => {
    await setFlag(await admin(), "jurisdictions", true);
    await createDemoSeries();
    const br = await member("brazil", "BR");
    await expect(buy(br)).resolves.toMatchObject({ status: "PENDING" });
    expect(await getProfile(br)).toMatchObject({ ageCheck: "declared", withdrawalWaived: true });
  });

  it("follows the current location: French rules in France and for an unknown country, relaxed abroad", async () => {
    await setFlag(await admin(), "jurisdictions", true);
    await createDemoSeries();
    for (const [name, first, last] of [["fr", "FR", "FR"], ["unknown", null, null], ["back", "BR", "FR"]] as const) {
      await expect(buy(await member(name, first, last))).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
    }
    await expect(buy(await member("abroad", "FR", "BR"))).resolves.toMatchObject({ status: "PENDING" });
  });

  it("keeps the age verification where a local law asks for it, and the waiver in the EU", async () => {
    await setFlag(await admin(), "jurisdictions", true);
    await createDemoSeries();
    await expect(buy(await member("us", "US"))).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
    await expect(buy(await member("pt", "PT"))).rejects.toMatchObject({ code: "WITHDRAWAL_WAIVER_REQUIRED" });
  });

  it("never relaxes an account without the adult box", async () => {
    await setFlag(await admin(), "jurisdictions", true);
    await createDemoSeries();
    const br = await member("brazil", "BR");
    await prisma.user.update({ where: { id: br }, data: { adultDeclaredAt: null } });
    await expect(buy(br)).rejects.toMatchObject({ code: "AGE_NOT_VERIFIED" });
  });

  it("refuses paid openings in Belgium", async () => {
    await setFlag(await admin(), "jurisdictions", true);
    await createDemoSeries();
    const be = await member("belgium", "BE");
    await prisma.user.update({ where: { id: be }, data: { ageVerifiedAt: new Date(), withdrawalWaivedAt: new Date() } });
    await expect(buy(be)).rejects.toMatchObject({ code: "NOT_AVAILABLE_IN_COUNTRY", status: 451 });
  });

  it("filters trading partners the same way", async () => {
    const a = await admin();
    const verified = (await createUser({ email: "v@x.test", username: "verified", ageVerifiedAt: new Date() })).id;
    const br = await member("brazil", "BR");
    const fr = await member("france", "FR");
    const half = await member("half", "FR", "BR");
    const away = await member("away", "BR", null);
    const ok = async () => {
      const where = await ageOkWhere();
      return (await prisma.user.findMany({ where: { AND: [where ?? {}, { id: { in: [verified, br, fr, half, away] } }] }, select: { id: true } })).map((u) => u.id).sort();
    };
    expect(await ok()).toEqual([verified]);
    await setFlag(a, "jurisdictions", true);
    expect(await ok()).toEqual([verified, br, half].sort());
    await setFlag(a, "ageVerification", false);
    expect(await ok()).toEqual([verified, br, fr, half, away].sort());
  });

  it("remembers the first and the last country of the successful sign-ins", async () => {
    vi.stubEnv("GEOIP_COUNTRY_HEADER", "x-country");
    const id = await member("traveller", null);
    const req = (country: string) => new Request("https://onlycase.test/api/auth/login", { headers: { "x-country": country, "x-real-ip": "203.0.113.5" } });
    await recordConnection(clientOf(req("br")), { method: "password", success: true, userId: id });
    await recordConnection(clientOf(req("PT")), { method: "password", success: true, userId: id });
    await recordConnection(clientOf(req("US")), { method: "password", success: false, userId: id, reason: "INVALID_CREDENTIALS" });
    await recordConnection(clientOf(req("XX")), { method: "password", success: true, userId: id });
    expect(await prisma.user.findUniqueOrThrow({ where: { id }, select: { firstCountry: true, lastCountry: true } })).toEqual({ firstCountry: "BR", lastCountry: "PT" });
  });

  it("ignores the country header unless the proxy is configured to set it", async () => {
    const id = await member("spoofer", null);
    await recordConnection(clientOf(new Request("https://onlycase.test/", { headers: { "x-country": "BR", "cf-ipcountry": "BR" } })), { method: "password", success: true, userId: id });
    await rememberCountry(id, "nope");
    expect(await prisma.user.findUniqueOrThrow({ where: { id }, select: { firstCountry: true, lastCountry: true } })).toEqual({ firstCountry: null, lastCountry: null });
  });

  it("updates the current country on every signed-in request, and only when it changed", async () => {
    vi.stubEnv("GEOIP_COUNTRY_HEADER", "x-country");
    const id = await member("mover", "FR");
    await prisma.user.update({ where: { id }, data: { emailVerifiedAt: new Date() } });
    request.cookies.set(SESSION_COOKIE, (await createSession(id)).token);
    const country = async () => (await prisma.user.findUniqueOrThrow({ where: { id }, select: { firstCountry: true, lastCountry: true } }));
    request.headers = new Headers({ "x-country": "BR" });
    expect(await getCurrentUser()).toMatchObject({ id, lastCountry: "BR" });
    expect(await country()).toEqual({ firstCountry: "FR", lastCountry: "BR" });
    request.headers = new Headers();
    await getCurrentUser();
    expect((await country()).lastCountry).toBe("BR"); // unknown: the last known country stays
    request.headers = new Headers({ "x-country": "FR" });
    await getCurrentUser();
    expect((await country()).lastCountry).toBe("FR");
  });
});
