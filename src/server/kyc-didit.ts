import { createHmac, timingSafeEqual } from "node:crypto";
import type { KycStatus } from "@/generated/prisma/client";
import { AppError } from "./errors";
import type { KycProvider } from "./kyc";

/**
 * Didit (didit.me): hosted ID document + selfie verification, 500 free checks a month.
 * Console: create a KYC workflow (ID verification, liveness, face match, minimum age 18), then a webhook pointing at
 * <APP_URL>/api/kyc/webhook/didit. Env: DIDIT_API_KEY, DIDIT_WORKFLOW_ID, DIDIT_WEBHOOK_SECRET (DIDIT_API_URL for tests).
 */
const MAX_WEBHOOK_SKEW_S = 300;

function config() {
  const apiKey = process.env.DIDIT_API_KEY, workflowId = process.env.DIDIT_WORKFLOW_ID, webhookSecret = process.env.DIDIT_WEBHOOK_SECRET;
  if (!apiKey || !workflowId || !webhookSecret) throw new AppError("KYC_PROVIDER_UNAVAILABLE", "Identity verification is not available yet.");
  return { apiKey, workflowId, webhookSecret, apiUrl: process.env.DIDIT_API_URL ?? "https://verification.didit.me" };
}

async function call(path: string, init: RequestInit = {}) {
  const { apiKey, apiUrl } = config();
  const res = await fetch(`${apiUrl}${path}`, { ...init, headers: { "x-api-key": apiKey, "Content-Type": "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Didit ${path}: HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}

/** Didit's session status → ours. An approved session must also carry an ID document of an adult (the workflow's age rule). */
export function diditOutcome(decision: { status?: string; id_verifications?: { age?: number | null }[] | null }): KycStatus {
  switch (decision.status) {
    case "Approved":
      return (decision.id_verifications ?? []).some((v) => typeof v.age === "number" && v.age >= 18) ? "APPROVED" : "DECLINED";
    case "Declined":
      return "DECLINED";
    case "Expired":
    case "Abandoned":
    case "Kyc Expired":
      return "EXPIRED";
    default:
      return "PENDING";
  }
}

/** Didit's canonical JSON for X-Signature-V2: keys sorted at every level, compact, non-ASCII left as is. */
const canonical = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canonical)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]))
  : v;

const sameHex = (expected: string, given: string | null) =>
  !!given && given.length === expected.length && timingSafeEqual(Buffer.from(expected), Buffer.from(given));

export function verifyDiditWebhook(rawBody: string, headers: Headers, secret: string, nowS = Date.now() / 1000): string | null {
  const ts = Number(headers.get("x-timestamp"));
  if (!Number.isFinite(ts) || Math.abs(nowS - ts) > MAX_WEBHOOK_SKEW_S) return null;
  let body: { session_id?: unknown };
  try { body = JSON.parse(rawBody); } catch { return null; }
  const hmac = (data: string) => createHmac("sha256", secret).update(data, "utf8").digest("hex");
  // V2 survives a re-encoded body; the raw-bytes signature is the fallback (floats Python and JS print differently).
  const ok = sameHex(hmac(JSON.stringify(canonical(body))), headers.get("x-signature-v2")) || sameHex(hmac(rawBody), headers.get("x-signature"));
  return ok && typeof body.session_id === "string" ? body.session_id : null;
}

export function diditProvider(): KycProvider {
  return {
    async createSession({ reference, email, locale, returnUrl }) {
      const { workflowId } = config();
      const s = await call("/v3/session/", {
        method: "POST",
        body: JSON.stringify({ workflow_id: workflowId, vendor_data: reference, callback: returnUrl, language: locale, contact_details: { email } }),
      });
      return { externalId: String(s.session_id), url: String(s.url) };
    },
    async fetchOutcome(externalId) {
      return diditOutcome(await call(`/v3/session/${encodeURIComponent(externalId)}/decision/`));
    },
    webhookSession(rawBody, headers) {
      return verifyDiditWebhook(rawBody, headers, config().webhookSecret);
    },
    async deleteSession(externalId) {
      await call(`/v3/session/${encodeURIComponent(externalId)}/delete/`, { method: "DELETE" });
    },
  };
}
