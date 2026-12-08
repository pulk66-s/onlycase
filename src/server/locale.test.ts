import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { PUT as putLocale } from "@/app/api/locale/route";
import { GET as history } from "@/app/api/me/history/route";
import { GET as getMe } from "@/app/api/me/route";
import { prisma } from "./db";
import { resetFlagCache } from "./flags";
import { hashPassword } from "./password";
import { createSession, deleteSession } from "./session";
import { createUser } from "./users";

/** The cookie jar Next would hold for this request; what the routes set lands here too. */
const jar = new Map<string, string>();
/** The options of the last `set` of each cookie (`maxAge: 0` clears it in the browser). */
const setOptions = new Map<string, { maxAge?: number } | undefined>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined),
    set: (k: string, v: string, o?: { maxAge?: number }) => {
      jar.set(k, v);
      setOptions.set(k, o);
    },
  }),
}));
// The routes run outside Next here: no request scope to opt out of prerendering.
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));

const PASSWORD = "a-strong-password-42";
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
const req = (url: string, init: RequestInit = {}) => new Request(`http://app.test${url}`, { ...init, headers: { "Content-Type": "application/json", cookie: cookieHeader(), ...init.headers } });
const me = () => getMe(req("/api/me"), undefined);
const locale = (value: string) => putLocale(req("/api/locale", { method: "PUT", body: JSON.stringify({ locale: value }) }), undefined);
const stored = async () => (await prisma.user.findUniqueOrThrow({ where: { email: "lea@test.local" } })).locale;

let userId: string;
beforeEach(async () => {
  await resetDb();
  jar.clear();
  setOptions.clear();
  const u = await createUser({ email: "lea@test.local", username: "lea" });
  userId = (await prisma.user.update({ where: { id: u.id }, data: { emailVerifiedAt: new Date(), passwordHash: await hashPassword(PASSWORD), locale: "fr" } })).id;
});

describe("language of a member", () => {
  it("signing in on a browser without a language cookie gives it the account's language", async () => {
    const res = await loginRoute(req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "lea@test.local", password: PASSWORD }) }), undefined);
    expect(res.status).toBe(200);
    expect(jar.get("oc_locale")).toBe("fr");
  });

  it("signing in without a language cookie prefers the browser's language, and stores it on the account too", async () => {
    await prisma.user.update({ where: { id: userId }, data: { locale: "en" } });
    await loginRoute(req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "lea@test.local", password: PASSWORD }), headers: { "accept-language": "fr-FR,fr;q=0.9" } }), undefined);
    expect([jar.get("oc_locale"), await stored()]).toEqual(["fr", "fr"]);
  });

  it("signing in replaces a language cookie that is no longer usable", async () => {
    jar.set("oc_locale", "de");
    await loginRoute(req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "lea@test.local", password: PASSWORD }), headers: { "accept-language": "en" } }), undefined);
    expect([jar.get("oc_locale"), await stored()]).toEqual(["en", "en"]);
  });

  it("signing in keeps a language the visitor already chose", async () => {
    jar.set("oc_locale", "en");
    await loginRoute(req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "lea@test.local", password: PASSWORD }) }), undefined);
    expect(jar.get("oc_locale")).toBe("en");
  });

  it("GET /api/me copies the chosen language to the account, and without a choice puts the account's in the cookie", async () => {
    jar.set("oc_session", (await createSession(userId)).token);
    expect((await me()).status).toBe(200);
    expect([await stored(), jar.get("oc_locale")]).toEqual(["fr", "fr"]);
    jar.set("oc_locale", "en");
    await me();
    expect(await stored()).toBe("en");
    // An unusable cookie is replaced by the member's language (browser, else account).
    jar.set("oc_locale", "de");
    await me();
    expect([await stored(), jar.get("oc_locale")]).toEqual(["en", "en"]);
  });

  it("PUT /api/locale takes a known language only", async () => {
    expect((await locale("fr")).status).toBe(200);
    expect(jar.get("oc_locale")).toBe("fr");
    expect((await locale("de")).status).toBe(400);
  });

  it("PUT /api/locale refuses Spanish while its flag `lang_es` is off, and takes it once on", async () => {
    expect((await locale("es")).status).toBe(503);
    expect(jar.get("oc_locale")).toBeUndefined();
    await prisma.featureFlag.create({ data: { key: "lang_es", enabled: true } });
    resetFlagCache();
    expect((await locale("es")).status).toBe(200);
    expect(jar.get("oc_locale")).toBe("es");
  });
});

describe("a stale session cookie", () => {
  // While `oc_session` is set, the bare-path rewrites skip Accept-Language (src/i18n/rewrites.ts): a signed-out French
  // visitor would stay on English until the cookie expires.
  const cleared = () => jar.get("oc_session") === "" && setOptions.get("oc_session")?.maxAge === 0;

  it("is cleared by GET /api/me when the session is unknown, revoked or expired", async () => {
    jar.set("oc_session", "forged");
    expect((await me()).status).toBe(401);
    expect(cleared()).toBe(true);

    const { token } = await createSession(userId);
    await deleteSession(token);
    jar.set("oc_session", token);
    setOptions.clear();
    expect((await me()).status).toBe(401);
    expect(cleared()).toBe(true);

    const expired = await createSession(userId);
    await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    jar.set("oc_session", expired.token);
    setOptions.clear();
    expect((await me()).status).toBe(401);
    expect(cleared()).toBe(true);
  });

  it("is left alone by every other route: a request in flight after a password change must not delete the new cookie", async () => {
    const { token } = await createSession(userId);
    await deleteSession(token);
    jar.set("oc_session", token);
    expect((await history(req("/api/me/history"), undefined)).status).toBe(401);
    expect((await locale("fr")).status).toBe(200);
    expect([jar.get("oc_session"), setOptions.has("oc_session")]).toEqual([token, false]);
  });

  it("is kept when the session is valid, even for a member who may not sign in yet", async () => {
    jar.set("oc_session", (await createSession(userId)).token);
    expect((await me()).status).toBe(200);
    expect(setOptions.has("oc_session")).toBe(false);

    await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: null } });
    expect((await me()).status).toBe(401);
    expect(setOptions.has("oc_session")).toBe(false);
  });

  it("is left alone when there is none", async () => {
    expect((await me()).status).toBe(401);
    expect(setOptions.has("oc_session")).toBe(false);
  });
});
