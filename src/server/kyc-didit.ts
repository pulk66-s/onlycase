import { createHmac, timingSafeEqual } from "node:crypto";
import type { KycStatus } from "@/generated/prisma/client";
import { AppError } from "./errors";
import type { KycProvider } from "./kyc";

/**
 * Didit (didit.me): hosted ID document + selfie verification, billed per check from a monthly credit ($10 free a month; the
 * monthly budget of verification-budget.ts keeps us within it).
 * Console: create a KYC workflow (ID verification, liveness, face match, minimum age 18) and, for the members' age check, an
 * age workflow (age estimation + liveness, decline under 18, ID document fallback near the threshold if wanted); then one
 * webhook pointing at <APP_URL>/api/kyc/webhook/didit, for both. Env: DIDIT_API_KEY, DIDIT_WORKFLOW_ID (KYC),
 * DIDIT_AGE_WORKFLOW_ID (age), DIDIT_WEBHOOK_SECRET (DIDIT_API_URL for tests).
 */
const MAX_WEBHOOK_SKEW_S = 300;

type Workflow = "kyc" | "age";
const WORKFLOW_VAR: Record<Workflow, string> = { kyc: "DIDIT_WORKFLOW_ID", age: "DIDIT_AGE_WORKFLOW_ID" };

function unavailable(workflow: Workflow): AppError {
  return workflow === "kyc"
    ? new AppError("KYC_PROVIDER_UNAVAILABLE", "Identity verification is not available yet.")
    : new AppError("AGE_PROVIDER_UNAVAILABLE", "Age verification is not available yet.");
}

function config(workflow: Workflow) {
  const apiKey = process.env.DIDIT_API_KEY, workflowId = process.env[WORKFLOW_VAR[workflow]], webhookSecret = process.env.DIDIT_WEBHOOK_SECRET;
  if (!apiKey || !workflowId || !webhookSecret) throw unavailable(workflow);
  return { apiKey, workflowId, webhookSecret, apiUrl: process.env.DIDIT_API_URL ?? "https://verification.didit.me" };
}

async function call(workflow: Workflow, path: string, init: RequestInit = {}) {
  const { apiKey, apiUrl } = config(workflow);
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

type AgeDecision = {
  status?: string;
  id_verifications?: { age?: number | null }[] | null;
  liveness_checks?: { age_estimation?: number | null }[] | null;
};

/**
 * Didit's session status → ours, for a member's age check. An approved session must also carry an adult age: the estimate
 * of a liveness check, or the age on an ID document (the workflow's fallback near the threshold). Other statuses: as KYC.
 */
export function diditAgeOutcome(decision: AgeDecision): KycStatus {
  if (decision.status !== "Approved") return diditOutcome(decision);
  const adult = (age: unknown) => typeof age === "number" && age >= 18;
  const ok = (decision.id_verifications ?? []).some((v) => adult(v.age)) || (decision.liveness_checks ?? []).some((c) => adult(c.age_estimation));
  return ok ? "APPROVED" : "DECLINED";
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

function provider(workflow: Workflow, outcome: (decision: AgeDecision) => KycStatus): KycProvider {
  return {
    async createSession({ reference, email, locale, returnUrl }) {
      const { workflowId } = config(workflow);
      const s = await call(workflow, "/v3/session/", {
        method: "POST",
        body: JSON.stringify({ workflow_id: workflowId, vendor_data: reference, callback: returnUrl, language: locale, contact_details: { email } }),
      });
      return { externalId: String(s.session_id), url: String(s.url) };
    },
    async fetchOutcome(externalId) {
      return outcome(await call(workflow, `/v3/session/${encodeURIComponent(externalId)}/decision/`));
    },
    // One webhook for every workflow: only the secret is needed to authenticate it.
    webhookSession(rawBody, headers) {
      const secret = process.env.DIDIT_WEBHOOK_SECRET;
      if (!secret) throw unavailable(workflow);
      return verifyDiditWebhook(rawBody, headers, secret);
    },
    async deleteSession(externalId) {
      await call(workflow, `/v3/session/${encodeURIComponent(externalId)}/delete/`, { method: "DELETE" });
    },
  };
}

/** Creators' identity (DIDIT_WORKFLOW_ID). */
export const diditProvider = (): KycProvider => provider("kyc", diditOutcome);

/** Members' age (DIDIT_AGE_WORKFLOW_ID): same account, webhook and secret, another workflow. */
export const diditAgeProvider = (): KycProvider => provider("age", diditAgeOutcome);
