import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { enableCreator, getStudio } from "./creator";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { handleKycWebhook, refreshKyc, startKyc } from "./kyc";
import { diditOutcome, verifyDiditWebhook } from "./kyc-didit";
import { createUser } from "./users";

const SECRET = "whsec_test";
let userId: string, creatorId: string;
/** Didit's fake API: the decision each session returns, and every call made. */
let decisions: Record<string, unknown>;
let calls: { method: string; url: string; body: unknown; apiKey: string | null }[];
let nextSession = 0;

function sign(body: object, ts = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  return { raw, headers: new Headers({ "x-timestamp": String(ts), "x-signature": createHmac("sha256", SECRET).update(raw).digest("hex") }) };
}
const adult = { status: "Approved", id_verifications: [{ age: 31 }] };

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("KYC_VERIFICATION", "didit");
  vi.stubEnv("DIDIT_API_KEY", "key_test");
  vi.stubEnv("DIDIT_WORKFLOW_ID", "wf_test");
  vi.stubEnv("DIDIT_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("DIDIT_API_URL", "https://didit.test");
  decisions = {};
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null, apiKey: new Headers(init.headers).get("x-api-key") });
    if (init.method === "POST") {
      const id = `sess-${++nextSession}`;
      return Response.json({ session_id: id, url: `https://verify.didit.test/${id}`, status: "Not Started" }, { status: 201 });
    }
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    const id = /session\/([^/]+)\/decision/.exec(url)![1];
    return Response.json(decisions[id] ?? { status: "In Progress" });
  });
  const user = await createUser({ email: "lea@test.local", username: "lea", ageVerifiedAt: new Date() });
  userId = user.id;
  await enableCreator(userId, { handle: "lea", displayName: "Léa", acceptTerms: true });
  creatorId = (await prisma.creator.findUniqueOrThrow({ where: { userId } })).id;
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const verifiedAt = async () => (await prisma.creator.findUniqueOrThrow({ where: { id: creatorId } })).kycVerifiedAt;

describe("creator KYC (Didit)", () => {
  it("opens a session for the creator and reuses it while it is pending", async () => {
    const { url } = await startKyc(userId, "fr");
    expect(url).toBe("https://verify.didit.test/sess-" + nextSession);
    expect(calls[0]).toMatchObject({
      method: "POST", url: "https://didit.test/v3/session/", apiKey: "key_test",
      body: { workflow_id: "wf_test", vendor_data: creatorId, callback: "http://localhost:3000/#studio", language: "fr", contact_details: { email: "lea@test.local" } },
    });
    expect((await startKyc(userId, "fr")).url).toBe(url);
    expect(calls).toHaveLength(1);
    expect((await getStudio(userId)).creator).toMatchObject({ kycVerified: false, kycStatus: "PENDING", kycAvailable: true });
  });

  it("verifies the creator on a signed webhook, reading the outcome from Didit's API", async () => {
    await startKyc(userId, "en");
    const id = `sess-${nextSession}`;
    decisions[id] = adult;
    // Forged or stale calls are refused, whatever their body says.
    await expect(handleKycWebhook("didit", JSON.stringify({ session_id: id }), new Headers({ "x-timestamp": String(Math.floor(Date.now() / 1000)), "x-signature": "00" }))).rejects.toMatchObject({ code: "INVALID_SIGNATURE" });
    const old = sign({ session_id: id }, Math.floor(Date.now() / 1000) - 600);
    await expect(handleKycWebhook("didit", old.raw, old.headers)).rejects.toMatchObject({ code: "INVALID_SIGNATURE" });
    expect(await verifiedAt()).toBeNull();

    const ok = sign({ session_id: id, status: "Declined" /* ignored: the API is the source of truth */ });
    await handleKycWebhook("didit", ok.raw, ok.headers);
    expect(await verifiedAt()).not.toBeNull();
    expect((await getStudio(userId)).creator).toMatchObject({ kycVerified: true, kycStatus: "APPROVED" });
    await expect(startKyc(userId, "en")).rejects.toMatchObject({ code: "KYC_ALREADY_VERIFIED" });
  });

  it("ignores a webhook about an unknown session and refuses an unknown provider", async () => {
    const s = sign({ session_id: "someone-else" });
    await handleKycWebhook("didit", s.raw, s.headers);
    expect(calls).toHaveLength(0);
    await expect(handleKycWebhook("acme", s.raw, s.headers)).rejects.toMatchObject({ code: "KYC_PROVIDER_UNAVAILABLE" });
  });

  it("refreshes a pending session on return, and takes the verification back when Didit revokes it", async () => {
    await startKyc(userId, "en");
    const id = `sess-${nextSession}`;
    expect(await refreshKyc(userId)).toEqual({ kycStatus: "PENDING", kycAvailable: true });
    decisions[id] = adult;
    expect(await refreshKyc(userId)).toEqual({ kycStatus: "APPROVED", kycAvailable: true });

    decisions[id] = { status: "Kyc Expired" };
    const s = sign({ session_id: id });
    await handleKycWebhook("didit", s.raw, s.headers);
    expect(await verifiedAt()).toBeNull();
    expect((await getStudio(userId)).creator).toMatchObject({ kycVerified: false, kycStatus: "EXPIRED" });
    // A new attempt opens a new session.
    expect((await startKyc(userId, "en")).url).toBe(`https://verify.didit.test/sess-${nextSession}`);
  });

  it("is unavailable without a configured provider", async () => {
    vi.stubEnv("KYC_VERIFICATION", "mock");
    await prisma.creator.update({ where: { id: creatorId }, data: { kycVerifiedAt: null } });
    await expect(startKyc(userId, "en")).rejects.toMatchObject({ code: "KYC_PROVIDER_UNAVAILABLE" });
    expect((await getStudio(userId)).creator).toMatchObject({ kycStatus: null, kycAvailable: false });
    vi.stubEnv("KYC_VERIFICATION", "didit");
    vi.stubEnv("DIDIT_API_KEY", "");
    await expect(startKyc(userId, "en")).rejects.toMatchObject({ code: "KYC_PROVIDER_UNAVAILABLE" });
  });

  it("is switched off with the kycVerification flag", async () => {
    const admin = await prisma.user.create({ data: { email: "admin@test.local", username: "admin", role: "ADMIN" } });
    await setFlag(admin.id, "kycVerification", false);
    await expect(startKyc(userId, "en")).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
    await expect(refreshKyc(userId)).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
    expect(calls).toHaveLength(0);
  });

  it("erases the sessions, here and at Didit, when the account is deleted", async () => {
    await startKyc(userId, "en");
    await deleteAccount(userId, undefined);
    expect(await prisma.kycSession.count()).toBe(0);
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", url: `https://didit.test/v3/session/sess-${nextSession}/delete/` });
  });
});

describe("Didit helpers", () => {
  it("maps decisions: an approved session needs an adult ID document", () => {
    expect(diditOutcome(adult)).toBe("APPROVED");
    expect(diditOutcome({ status: "Approved", id_verifications: [{ age: 17 }] })).toBe("DECLINED");
    expect(diditOutcome({ status: "Approved", id_verifications: null })).toBe("DECLINED");
    expect(diditOutcome({ status: "Declined" })).toBe("DECLINED");
    expect(diditOutcome({ status: "Abandoned" })).toBe("EXPIRED");
    expect(diditOutcome({ status: "In Review" })).toBe("PENDING");
  });

  it("accepts the canonical V2 signature, even on a re-encoded body", () => {
    const now = 1_800_000_000;
    const canonical = '{"a":1,"decision":{"status":"Approved","z":"é"},"session_id":"s1"}';
    const v2 = createHmac("sha256", SECRET).update(canonical).digest("hex");
    const reencoded = '{ "session_id": "s1", "decision": { "z": "\\u00e9", "status": "Approved" }, "a": 1 }';
    expect(verifyDiditWebhook(reencoded, new Headers({ "x-timestamp": String(now), "x-signature-v2": v2 }), SECRET, now)).toBe("s1");
    expect(verifyDiditWebhook(reencoded, new Headers({ "x-timestamp": String(now), "x-signature-v2": v2 }), "other", now)).toBeNull();
  });
});
