import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { refreshAgeVerification, startAgeVerification } from "./age-verification";
import { enableCreator } from "./creator";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { handleKycWebhook, startKyc } from "./kyc";
import { diditAgeOutcome } from "./kyc-didit";
import { getProfile } from "./profile";
import { createUser } from "./users";
import { usageMonth } from "./verification-budget";

const SECRET = "whsec_test";
let userId: string;
/** Didit's fake API: the decision each session returns, and every call made. */
let decisions: Record<string, unknown>;
let calls: { method: string; url: string; body: Record<string, unknown> | null }[];
let nextSession = 0;
let failCreate = false;

function sign(body: object, ts = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  return { raw, headers: new Headers({ "x-timestamp": String(ts), "x-signature": createHmac("sha256", SECRET).update(raw).digest("hex") }) };
}
const adultFace = { status: "Approved", liveness_checks: [{ age_estimation: 27.4 }] };
const lastSession = () => `sess-${nextSession}`;
const verifiedAt = async (id = userId) => (await prisma.user.findUniqueOrThrow({ where: { id } })).ageVerifiedAt;
const usage = () => prisma.providerUsage.findUnique({ where: { provider_month: { provider: "didit", month: usageMonth() } } });

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("AGE_VERIFICATION", "didit");
  vi.stubEnv("KYC_VERIFICATION", "didit");
  vi.stubEnv("DIDIT_API_KEY", "key_test");
  vi.stubEnv("DIDIT_WORKFLOW_ID", "wf_kyc");
  vi.stubEnv("DIDIT_AGE_WORKFLOW_ID", "wf_age");
  vi.stubEnv("DIDIT_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("DIDIT_API_URL", "https://didit.test");
  vi.stubEnv("DIDIT_MONTHLY_BUDGET_CENTS", "");
  vi.stubEnv("DIDIT_KYC_COST_CENTS", "");
  vi.stubEnv("DIDIT_AGE_COST_CENTS", "");
  decisions = {};
  calls = [];
  failCreate = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    if (init.method === "POST") {
      if (failCreate) return new Response("boom", { status: 500 });
      const id = `sess-${++nextSession}`;
      return Response.json({ session_id: id, url: `https://verify.didit.test/${id}`, status: "Not Started" }, { status: 201 });
    }
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    const id = /session\/([^/]+)\/decision/.exec(url)![1];
    return Response.json(decisions[id] ?? { status: "In Progress" });
  });
  userId = (await createUser({ email: "max@test.local", username: "max" })).id;
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("members' age verification (Didit)", () => {
  it("opens a session on the age workflow and reuses it while it is pending", async () => {
    const { url } = await startAgeVerification(userId, "fr");
    expect(url).toBe(`https://verify.didit.test/${lastSession()}`);
    expect(calls[0]).toMatchObject({
      method: "POST", url: "https://didit.test/v3/session/",
      body: { workflow_id: "wf_age", vendor_data: userId, callback: "http://localhost:3000/#age", language: "fr", contact_details: { email: "max@test.local" } },
    });
    expect((await startAgeVerification(userId, "fr")).url).toBe(url);
    expect(calls).toHaveLength(1);
    expect(await getProfile(userId)).toMatchObject({ ageVerifiedAt: null, ageCheckStatus: "PENDING", ageCheckAvailable: true });
  });

  it("verifies the age on the shared KYC webhook, reading the outcome from Didit's API", async () => {
    await startAgeVerification(userId, "en");
    decisions[lastSession()] = adultFace;
    const forged = new Headers({ "x-timestamp": String(Math.floor(Date.now() / 1000)), "x-signature": "00" });
    await expect(handleKycWebhook("didit", JSON.stringify({ session_id: lastSession() }), forged)).rejects.toMatchObject({ code: "INVALID_SIGNATURE" });
    expect(await verifiedAt()).toBeNull();

    const ok = sign({ session_id: lastSession(), status: "Declined" /* ignored: the API is the source of truth */ });
    await handleKycWebhook("didit", ok.raw, ok.headers);
    expect(await verifiedAt()).not.toBeNull();
    expect(await getProfile(userId)).toMatchObject({ ageCheckStatus: "APPROVED" });
    await expect(startAgeVerification(userId, "en")).rejects.toMatchObject({ code: "AGE_ALREADY_VERIFIED" });
  });

  it("authenticates the webhook with the secret alone, when only the age workflow is configured", async () => {
    await startAgeVerification(userId, "en");
    vi.stubEnv("DIDIT_WORKFLOW_ID", "");
    decisions[lastSession()] = adultFace;
    const ok = sign({ session_id: lastSession() });
    await handleKycWebhook("didit", ok.raw, ok.headers);
    expect(await verifiedAt()).not.toBeNull();
  });

  it("refreshes on return; a declined check leaves the age unverified and a new attempt opens a new session", async () => {
    await startAgeVerification(userId, "en");
    const first = lastSession();
    expect(await refreshAgeVerification(userId)).toEqual({ ageCheckStatus: "PENDING", ageCheckAvailable: true });
    decisions[first] = { status: "Approved", liveness_checks: [{ age_estimation: 16 }] };
    expect(await refreshAgeVerification(userId)).toEqual({ ageCheckStatus: "DECLINED", ageCheckAvailable: true });
    expect(await verifiedAt()).toBeNull();
    expect((await startAgeVerification(userId, "en")).url).toBe(`https://verify.didit.test/${lastSession()}`);
    expect(lastSession()).not.toBe(first);
  });

  it("takes the verification back when Didit declines an approved check on review", async () => {
    await startAgeVerification(userId, "en");
    decisions[lastSession()] = adultFace;
    await refreshAgeVerification(userId);
    expect(await verifiedAt()).not.toBeNull();
    decisions[lastSession()] = { status: "Declined" };
    const s = sign({ session_id: lastSession() });
    await handleKycWebhook("didit", s.raw, s.headers);
    expect(await verifiedAt()).toBeNull();
  });

  it("is unavailable without a configured provider, and switched off with the ageVerification flag", async () => {
    vi.stubEnv("AGE_VERIFICATION", "mock");
    await expect(startAgeVerification(userId, "en")).rejects.toMatchObject({ code: "AGE_PROVIDER_UNAVAILABLE" });
    expect(await getProfile(userId)).toMatchObject({ ageCheckStatus: null, ageCheckAvailable: false });
    vi.stubEnv("AGE_VERIFICATION", "didit");
    vi.stubEnv("DIDIT_AGE_WORKFLOW_ID", "");
    await expect(startAgeVerification(userId, "en")).rejects.toMatchObject({ code: "AGE_PROVIDER_UNAVAILABLE" });

    const admin = await prisma.user.create({ data: { email: "admin@test.local", username: "admin", role: "ADMIN" } });
    await setFlag(admin.id, "ageVerification", false);
    await expect(startAgeVerification(userId, "en")).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
    await expect(refreshAgeVerification(userId)).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
    expect(calls).toHaveLength(0);
  });

  it("erases the age checks, here and at Didit, when the account is deleted", async () => {
    await startAgeVerification(userId, "en");
    await deleteAccount(userId, undefined);
    expect(await prisma.ageCheckSession.count()).toBe(0);
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", url: `https://didit.test/v3/session/${lastSession()}/delete/` });
    // The credit spent stays spent.
    expect(await usage()).toMatchObject({ spentCents: 20, sessions: 1 });
  });
});

describe("Didit monthly budget", () => {
  async function member(n: number) {
    return (await createUser({ email: `m${n}@test.local`, username: `m${n}` })).id;
  }

  it("counts each new session's cost, not the reused ones, and refuses a session past the budget", async () => {
    vi.stubEnv("DIDIT_MONTHLY_BUDGET_CENTS", "50");
    await startAgeVerification(userId, "en");
    await startAgeVerification(userId, "en"); // reused: free
    expect(await usage()).toMatchObject({ spentCents: 20, sessions: 1 });
    await startAgeVerification(await member(1), "en");
    expect(await usage()).toMatchObject({ spentCents: 40, sessions: 2 });

    const third = await member(2);
    await expect(startAgeVerification(third, "en")).rejects.toMatchObject({ code: "VERIFICATION_BUDGET_REACHED", status: 503 });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2); // Didit never called for the refused one
    expect(await prisma.ageCheckSession.count()).toBe(2);

    // A raised budget (paid plan) lets it through.
    vi.stubEnv("DIDIT_MONTHLY_BUDGET_CENTS", "60");
    await startAgeVerification(third, "en");
    expect(await usage()).toMatchObject({ spentCents: 60, sessions: 3 });
  });

  it("is shared with the creators' KYC, at its own cost", async () => {
    vi.stubEnv("DIDIT_MONTHLY_BUDGET_CENTS", "40");
    const creator = (await createUser({ email: "lea@test.local", username: "lea", ageVerifiedAt: new Date() })).id;
    await enableCreator(creator, { handle: "lea", displayName: "Léa", acceptTerms: true });
    await startKyc(creator, "en");
    expect(await usage()).toMatchObject({ spentCents: 33, sessions: 1 });
    await expect(startAgeVerification(userId, "en")).rejects.toMatchObject({ code: "VERIFICATION_BUDGET_REACHED" });
  });

  it("starts again from zero the next month", async () => {
    vi.stubEnv("DIDIT_MONTHLY_BUDGET_CENTS", "20");
    await prisma.providerUsage.create({ data: { provider: "didit", month: "2020-01", spentCents: 20, sessions: 1 } });
    await startAgeVerification(userId, "en");
    expect(await usage()).toMatchObject({ spentCents: 20, sessions: 1 });
  });

  it("counts nothing when Didit fails to open the session", async () => {
    failCreate = true;
    await expect(startAgeVerification(userId, "en")).rejects.toThrow();
    expect((await usage())?.spentCents ?? 0).toBe(0);
    expect(await prisma.ageCheckSession.count()).toBe(0);
  });

  it("lets only one of two concurrent sessions take the last of the budget", async () => {
    vi.stubEnv("DIDIT_MONTHLY_BUDGET_CENTS", "20");
    const results = await Promise.allSettled([startAgeVerification(userId, "en"), startAgeVerification(await member(3), "en")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "VERIFICATION_BUDGET_REACHED" } });
    expect(await usage()).toMatchObject({ spentCents: 20, sessions: 1 });
  });
});

describe("Didit age outcome", () => {
  it("needs an adult age: a liveness estimate or an ID document", () => {
    expect(diditAgeOutcome(adultFace)).toBe("APPROVED");
    expect(diditAgeOutcome({ status: "Approved", id_verifications: [{ age: 40 }] })).toBe("APPROVED");
    expect(diditAgeOutcome({ status: "Approved", liveness_checks: [{ age_estimation: 17.9 }] })).toBe("DECLINED");
    expect(diditAgeOutcome({ status: "Approved", liveness_checks: [{ age_estimation: null }], id_verifications: null })).toBe("DECLINED");
    expect(diditAgeOutcome({ status: "Approved" })).toBe("DECLINED");
    expect(diditAgeOutcome({ status: "Declined" })).toBe("DECLINED");
    expect(diditAgeOutcome({ status: "Expired" })).toBe("EXPIRED");
    expect(diditAgeOutcome({ status: "In Review" })).toBe("PENDING");
  });
});
