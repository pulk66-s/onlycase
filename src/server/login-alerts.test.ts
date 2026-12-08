import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as googleCallback } from "@/app/api/auth/google/callback/route";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as codeRoute } from "@/app/api/auth/two-factor/route";
import { base32Decode, totp } from "@/lib/totp";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import type { GoogleProfile } from "./accounts";
import { settleBackground } from "./background";
import { recordConnection } from "./connection-log";
import { prisma } from "./db";
import { browserFamily, deviceKey, deviceNetwork, deviceOf, osFamily } from "./device";
import { resetFlagCache } from "./flags";
import { checkNewDevice, LOGIN_ALERT_WINDOW_DAYS } from "./login-alerts";
import { mails } from "./mail";
import { hashPassword } from "./password";
import { confirmEnrolment, startEnrolment } from "./two-factor";

/**
 * New sign-in alerts (flag loginAlerts, src/server/login-alerts.ts): an email after a sign-in from a device the account hasn't
 * used in 90 days; never for the first sign-in, at most one per hour, sent after the answer; nothing at all while off.
 */

type Sent = { to: string; kind: string; subject: string; text: string; html?: string };
const outbox = vi.hoisted(() => ({ sent: [] as Sent[], gate: null as Promise<void> | null }));
vi.mock("./mail", async (original) => {
  const real = await original<typeof import("./mail")>();
  return {
    ...real,
    sendMail: async (m: Sent) => {
      if (outbox.gate) await outbox.gate;
      outbox.sent.push(m);
      return real.sendMail(m);
    },
  };
});
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (k: string) => (jar.has(k) ? { name: k, value: jar.get(k) } : undefined), set: (k: string, v: string) => { jar.set(k, v); } }),
}));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: async () => {} }));
let profile: GoogleProfile;
vi.mock("./google", () => ({ googleConfigured: () => true, fetchGoogleProfile: async () => profile }));

const PASSWORD = "a-strong-password-42";
const CHROME_WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const CHROME_WIN_NEXT = CHROME_WIN.replace("Chrome/131", "Chrome/132");
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const HOME = "203.0.113.7";
const AWAY = "198.51.100.23";

type Seen = { ua: string; ip: string };
const at = (ua: string, ip: string): Seen => ({ ua, ip });
const reqHeaders = (d: Seen) => ({ "Content-Type": "application/json", "x-forwarded-for": d.ip, "user-agent": d.ua });
const login = (d: Seen, email = "lea@test.local") =>
  loginRoute(new Request("http://app.test/api/auth/login", { method: "POST", headers: reqHeaders(d), body: JSON.stringify({ email, password: PASSWORD }) }), undefined);
const google = (d: Seen) => {
  jar.set("oc_oauth", JSON.stringify({ state: "st", verifier: "ver", consent: true }));
  return googleCallback(new Request("http://app.test/api/auth/google/callback?code=c0de&state=st", { headers: reqHeaders(d) }));
};
const sendCode = (d: Seen, code: string) =>
  codeRoute(new Request("http://app.test/api/auth/two-factor", { method: "POST", headers: reqHeaders(d), body: JSON.stringify({ code }) }), undefined);
const flag = (key: string, enabled: boolean) => prisma.featureFlag.upsert({ where: { key }, create: { key, enabled }, update: { enabled } }).then(resetFlagCache);
const alerts = () => prisma.emailLog.findMany({ where: { kind: "LOGIN_ALERT" } });
const counters = () => prisma.rateLimitHit.count({ where: { key: { startsWith: "login-alert:" } } });
/** Signs in and waits for the background check. */
const signIn = async (d: Seen) => {
  const res = await login(d);
  await settleBackground();
  return res;
};
const lastLogId = async () => (await prisma.connectionLog.findFirstOrThrow({ orderBy: { createdAt: "desc" } })).id;

let lea: string;

beforeEach(async () => {
  await resetDb();
  jar.clear();
  outbox.sent = [];
  outbox.gate = null;
  lea = (await prisma.user.create({ data: { email: "lea@test.local", username: "lea", emailVerifiedAt: new Date(), passwordHash: await hashPassword(PASSWORD), googleId: "g-lea" } })).id;
  profile = { sub: "g-lea", email: "lea@test.local", emailVerified: true };
});
afterEach(() => {
  delete process.env.TWO_FACTOR_KEY;
});

describe("the device of a sign-in", () => {
  it("browser family and system, without versions", () => {
    expect([browserFamily(CHROME_WIN), osFamily(CHROME_WIN)]).toEqual(["Chrome", "Windows"]);
    expect([browserFamily(FIREFOX_LINUX), osFamily(FIREFOX_LINUX)]).toEqual(["Firefox", "Linux"]);
    expect([browserFamily(SAFARI_IPHONE), osFamily(SAFARI_IPHONE)]).toEqual(["Safari", "iOS"]);
    const edge = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    expect([browserFamily(edge), osFamily(edge)]).toEqual(["Edge", "macOS"]);
    const samsung = "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36";
    expect([browserFamily(samsung), osFamily(samsung)]).toEqual(["Samsung Internet", "Android"]);
    const opera = "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0";
    expect([browserFamily(opera), osFamily(opera)]).toEqual(["Opera", "ChromeOS"]);
    expect([browserFamily("curl/8.5.0"), osFamily("curl/8.5.0")]).toEqual([null, null]);
    expect([browserFamily(null), osFamily(undefined)]).toEqual([null, null]);
  });

  it("network: IPv4 /24, IPv6 /64 (an IPv4-mapped address as its IPv4), anything else as it is", () => {
    expect(deviceNetwork("203.0.113.7")).toBe("203.0.113.0/24");
    expect(deviceNetwork("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(deviceNetwork("::ffff:203.0.113.200")).toBe("203.0.113.0/24");
    expect(deviceNetwork("local")).toBe("local");
    expect(deviceNetwork("999.1.1.1")).toBe("999.1.1.1");
  });

  it("an update or a renumbered address in the same /24 is the same device; another browser, system or network is not", () => {
    const key = (ua: string, ip: string) => deviceKey(deviceOf(ua, ip));
    expect(key(CHROME_WIN_NEXT, "203.0.113.99")).toBe(key(CHROME_WIN, HOME));
    expect(key(FIREFOX_LINUX, HOME)).not.toBe(key(CHROME_WIN, HOME));
    expect(key(CHROME_WIN, "203.0.114.7")).not.toBe(key(CHROME_WIN, HOME));
    expect(key("", "local")).toBe("?|?|local");
  });
});

describe("flag off (the default): nothing changes", () => {
  it("sign-ins answer exactly as before; nothing is counted, written or sent", async () => {
    const answers: string[] = [];
    for (const d of [at(CHROME_WIN, HOME), at(FIREFOX_LINUX, AWAY), at(SAFARI_IPHONE, "192.0.2.1")]) {
      const res = await signIn(d);
      answers.push(`${res.status} ${res.headers.get("content-type")} ${await res.text()}`);
    }
    expect(answers).toEqual(Array(3).fill('200 application/json {"ok":true}'));
    expect(await checkNewDevice(await lastLogId())).toBe("off");
    expect(await prisma.connectionLog.count()).toBe(3);
    expect(await prisma.emailLog.count()).toBe(0);
    expect(await prisma.rateLimitHit.count({ where: { key: { startsWith: "login-alert" } } })).toBe(0);
    expect(outbox.sent).toEqual([]);
  });
});

describe("flag on", () => {
  beforeEach(() => flag("loginAlerts", true));

  it("the first sign-in of an account is skipped, then a known device is quiet and a new one gets one email", async () => {
    expect((await signIn(at(CHROME_WIN, HOME))).status).toBe(200);
    expect(await alerts()).toEqual([]);
    // Same browser updated, same network renumbered: known.
    await signIn(at(CHROME_WIN_NEXT, "203.0.113.42"));
    expect(await alerts()).toEqual([]);
    // Another browser, elsewhere: new.
    await signIn(at(FIREFOX_LINUX, AWAY));
    expect((await alerts()).map((r) => [r.to, r.status, r.subject])).toEqual([["lea@test.local", "SENT", "New sign-in to your OnlyCase account"]]);
    expect(outbox.sent[0].text).toContain("Device (approximate): Firefox on Linux\nMethod: Email and password\n");
  });

  it("an account created from an invitation (a register row only): its first password sign-in is skipped", async () => {
    await recordConnection({ ip: AWAY, userAgent: SAFARI_IPHONE }, { method: "register", success: true, userId: lea });
    await signIn(at(CHROME_WIN, HOME));
    expect(await alerts()).toEqual([]);
    // The register row's device counts as seen.
    await signIn(at(SAFARI_IPHONE, AWAY));
    expect(await alerts()).toEqual([]);
  });

  it("failed attempts and API tokens are no device: only successful interactive sign-ins count", async () => {
    await signIn(at(CHROME_WIN, HOME));
    await recordConnection({ ip: AWAY, userAgent: FIREFOX_LINUX }, { method: "password", success: false, userId: lea, reason: "INVALID_CREDENTIALS" });
    await recordConnection({ ip: AWAY, userAgent: FIREFOX_LINUX }, { method: "token", success: true, userId: lea });
    await signIn(at(FIREFOX_LINUX, AWAY));
    expect(await alerts()).toHaveLength(1);
  });

  it("a device last seen more than 90 days ago is new again", async () => {
    await signIn(at(CHROME_WIN, HOME));
    await signIn(at(FIREFOX_LINUX, AWAY));
    expect(await alerts()).toHaveLength(1);
    const old = new Date(Date.now() - (LOGIN_ALERT_WINDOW_DAYS + 1) * 86_400_000);
    await prisma.connectionLog.updateMany({ where: { ip: AWAY }, data: { createdAt: old } });
    await prisma.rateLimitHit.deleteMany();
    await signIn(at(FIREFOX_LINUX, AWAY));
    expect(await alerts()).toHaveLength(2);
    // Seen 89 days ago: known.
    await prisma.connectionLog.updateMany({ where: { ip: AWAY }, data: { createdAt: new Date(Date.now() - 89 * 86_400_000) } });
    await prisma.rateLimitHit.deleteMany();
    await signIn(at(FIREFOX_LINUX, AWAY));
    expect(await alerts()).toHaveLength(2);
  });

  it("a burst of new devices: one email per account per hour", async () => {
    await signIn(at(CHROME_WIN, HOME));
    await signIn(at(FIREFOX_LINUX, AWAY));
    const third = await login(at(SAFARI_IPHONE, "192.0.2.1"));
    await settleBackground();
    expect(third.status).toBe(200);
    expect(await checkNewDevice(await lastLogId())).toBe("burst");
    expect(await alerts()).toHaveLength(1);
    expect(await counters()).toBe(1);
    // An hour later, the next new device gets its email.
    await prisma.rateLimitHit.updateMany({ data: { at: new Date(Date.now() - 3_600_001) } });
    await signIn(at(SAFARI_IPHONE, "100.64.0.5")); // 192.0.2.0/24 was seen by the refused one: another network
    expect(await alerts()).toHaveLength(2);
  });

  it("the sign-in never waits for the email: it is sent after the answer", async () => {
    await signIn(at(CHROME_WIN, HOME));
    let open!: () => void;
    outbox.gate = new Promise((r) => { open = r; });
    const res = await login(at(FIREFOX_LINUX, AWAY));
    expect(await res.json()).toEqual({ ok: true });
    expect(outbox.sent).toEqual([]);
    open();
    await settleBackground();
    expect(outbox.sent).toHaveLength(1);
  });

  it("Google: a new device gets the email with the Google method; the first Google sign-in is skipped", async () => {
    expect((await google(at(CHROME_WIN, HOME))).status).toBe(303);
    await settleBackground();
    expect(await alerts()).toEqual([]);
    await google(at(SAFARI_IPHONE, AWAY));
    await settleBackground();
    expect(outbox.sent.map((m) => m.text.match(/Method: .*/)?.[0])).toEqual(["Method: Google account"]);
  });

  it("two-factor: the alert comes once the code step completes, and says so", async () => {
    process.env.TWO_FACTOR_KEY = "q2Xh3QeH4Yb2m1kU7Qz8cS0pV9wL6nR5tA3dF1gJ8kE=";
    await flag("twoFactor", true);
    await signIn(at(CHROME_WIN, HOME));
    const { secret } = await startEnrolment({ id: lea, email: "lea@test.local" });
    const key = base32Decode(secret)!;
    await confirmEnrolment(lea, totp(key, Date.now()), null);
    jar.clear();
    const away = at(FIREFOX_LINUX, AWAY);
    expect(await (await login(away)).json()).toEqual({ twoFactor: true });
    await settleBackground();
    expect(outbox.sent).toEqual([]);
    expect((await sendCode(away, totp(key, Date.now() + 30_000))).status).toBe(200);
    await settleBackground();
    expect(outbox.sent.map((m) => m.text.match(/Method: .*/)?.[0])).toEqual(["Method: Email and password, then a two-factor code"]);
  });

  it("an erased account gets nothing, and its counter and email log go with it", async () => {
    await signIn(at(CHROME_WIN, HOME));
    await signIn(at(FIREFOX_LINUX, AWAY));
    expect([await alerts(), await counters()].map((x) => (typeof x === "number" ? x : x.length))).toEqual([1, 1]);
    await deleteAccount(lea, PASSWORD);
    expect(await alerts()).toEqual([]);
    expect(await counters()).toBe(0);
    // A sign-in row left for it (the connection log is kept a year): no email.
    const id = await recordConnection({ ip: "192.0.2.1", userAgent: SAFARI_IPHONE }, { method: "password", success: true, userId: lea });
    expect(await checkNewDevice(id!)).toBe("gone");
    expect(outbox.sent).toHaveLength(1);
  });
});

describe("the email", () => {
  const base = { browser: "Firefox", os: "Linux", method: "password" as const, twoFactor: false };

  it("date in Paris time, approximate device, method, password-reset link; plain text, no address", () => {
    const m = mails.loginAlert("lea@test.local", { ...base, at: new Date(Date.UTC(2026, 6, 1, 12, 5)) }, "en");
    expect(m).toEqual({
      to: "lea@test.local",
      kind: "LOGIN_ALERT",
      subject: "New sign-in to your OnlyCase account",
      text: expect.any(String),
    });
    expect(m.text).toContain(`Date: ${new Intl.DateTimeFormat("en", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" }).format(new Date(Date.UTC(2026, 6, 1, 12, 5)))} (Paris time)`);
    expect(m.text).toMatch(/July 1, 2026 at 2:05\sPM/);
    expect(m.text).toContain("Device (approximate): Firefox on Linux\nMethod: Email and password\n");
    expect(m.text).toContain("If it wasn't you, change your password right away with this link:\nhttp://localhost:3000/?forgot=1\n");
    expect(m.html).toBeUndefined();
    expect(m.text).not.toMatch(/<img|\d+\.\d+\.\d+|::/);
  });

  it("French (tutoiement, winter time) and Spanish", () => {
    const fr = mails.loginAlert("lea@test.local", { ...base, browser: null, os: null, method: "google", twoFactor: true, at: new Date(Date.UTC(2026, 11, 3, 14, 5)) }, "fr");
    expect(fr.subject).toBe("Nouvelle connexion à ton compte OnlyCase");
    expect(fr.text).toContain("Date : 3 décembre 2026 à 15:05 (heure de Paris)\nAppareil (approximatif) : Navigateur inconnu sur système inconnu\nMéthode : Compte Google, puis un code de double authentification\n");
    expect(fr.text).toContain("Si ce n'était pas toi, change ton mot de passe tout de suite avec ce lien :\nhttp://localhost:3000/?forgot=1\n");
    const es = mails.loginAlert("lea@test.local", { ...base, at: new Date(Date.UTC(2026, 11, 3, 14, 5)) }, "es");
    expect(es.subject).toBe("Nuevo inicio de sesión en tu cuenta de OnlyCase");
    expect(es.text).toContain("Fecha: 3 de diciembre de 2026 a las 15:05 (hora de París)\n");
    expect(es.text).toContain("Dispositivo (aproximado): Firefox en Linux\nMétodo: Correo electrónico y contraseña\n");
  });

  it("the email actually sent carries no part of the address", async () => {
    await flag("loginAlerts", true);
    await signIn(at(CHROME_WIN, "2001:db8:1:2::5"));
    await signIn(at(FIREFOX_LINUX, AWAY));
    expect(outbox.sent).toHaveLength(1);
    for (const part of [AWAY, "198.51.100", "2001:db8"]) expect(outbox.sent[0].text).not.toContain(part);
  });
});
