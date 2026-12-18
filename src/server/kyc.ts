import type { KycStatus } from "@/generated/prisma/client";
import type { Locale } from "@/i18n/config";
import { prisma } from "./db";
import { handleAgeWebhook } from "./age-verification";
import { AppError } from "./errors";
import { requireFlag } from "./flags";
import { diditProvider } from "./kyc-didit";
import { rateLimit } from "./ratelimit";
import { withinBudget } from "./verification-budget";

/**
 * Creator identity verification (KYC) at an external provider. The creator is sent to the provider's hosted page (ID
 * document + selfie, age of majority); the provider then calls our webhook and we read the outcome back from its API.
 * Nothing but the outcome is stored here: the documents stay at the provider.
 *
 * KYC_VERIFICATION picks the provider: "mock" (development only, verified at once in enableCreator), or a name of
 * PROVIDERS. Adding a provider = one module implementing KycProvider, registered below, and its webhook URL
 * (/api/kyc/webhook/<name>) set in its console.
 */
export interface KycProvider {
  /** Opens a verification session for a creator (`reference` = our creator id) and returns where to send them. */
  createSession(input: { reference: string; email: string; locale: Locale; returnUrl: string }): Promise<{ externalId: string; url: string }>;
  /** Outcome of a session, read from the provider's API: never trusted from the browser or a webhook body. */
  fetchOutcome(externalId: string): Promise<KycStatus>;
  /** Authenticates a webhook call (signature) and returns the provider's session id it is about, or null if forged. */
  webhookSession(rawBody: string, headers: Headers): string | null;
  /** Erases a session and its documents at the provider (account deletion). */
  deleteSession(externalId: string): Promise<void>;
}

/** Same check as creator.ts's requireCreator (not imported: creator.ts reads the KYC state for the studio). */
async function requireCreator(userId: string) {
  const creator = await prisma.creator.findUnique({ where: { userId } });
  if (!creator || !creator.active) throw new AppError("CREATOR_REQUIRED", "Enable your creator account to continue.");
  return creator;
}

const PROVIDERS: Record<string, () => KycProvider> = { didit: diditProvider };

/** A pending session is reused for this long rather than opening (and paying for) a new one at each click. */
const REUSE_PENDING_MS = 3_600_000;

/** Name of the configured provider, or null (mock or nothing configured: the creator cannot start a verification). */
export function kycProviderName(): string | null {
  const name = process.env.KYC_VERIFICATION ?? "";
  return Object.hasOwn(PROVIDERS, name) ? name : null;
}

function provider(name: string): KycProvider {
  if (!Object.hasOwn(PROVIDERS, name)) throw new AppError("KYC_PROVIDER_UNAVAILABLE", "Identity verification is not available yet.");
  return PROVIDERS[name]();
}

/** Starts (or resumes) the creator's identity verification: the URL of the provider's page to send them to. */
export async function startKyc(userId: string, locale: Locale): Promise<{ url: string }> {
  await requireFlag("kycVerification");
  const creator = await requireCreator(userId);
  if (creator.kycVerifiedAt) throw new AppError("KYC_ALREADY_VERIFIED", "Your identity is already verified.");
  const name = kycProviderName();
  if (!name) throw new AppError("KYC_PROVIDER_UNAVAILABLE", "Identity verification is not available yet.");

  const pending = await prisma.kycSession.findFirst({
    where: { creatorId: creator.id, provider: name, status: "PENDING", createdAt: { gt: new Date(Date.now() - REUSE_PENDING_MS) } },
    orderBy: { createdAt: "desc" },
  });
  if (pending) return { url: pending.url };

  await rateLimit(`kyc:${userId}`, 5, 86_400_000);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  const returnUrl = `${process.env.APP_URL ?? "http://localhost:3000"}/#studio`;
  // A new session draws on the provider's monthly budget (verification-budget.ts).
  return withinBudget(name, "kyc", async () => {
    const session = await provider(name).createSession({ reference: creator.id, email: user.email, locale, returnUrl });
    await prisma.kycSession.create({ data: { creatorId: creator.id, provider: name, externalId: session.externalId, url: session.url } });
    return { url: session.url };
  });
}

/** Status shown in the studio: verified, or the latest session's (null = never started). */
export async function kycState(creator: { id: string; kycVerifiedAt: Date | null }) {
  const last = creator.kycVerifiedAt ? null : await prisma.kycSession.findFirst({ where: { creatorId: creator.id }, orderBy: { createdAt: "desc" }, select: { status: true } });
  return { kycStatus: creator.kycVerifiedAt ? ("APPROVED" as KycStatus) : (last?.status ?? null), kycAvailable: kycProviderName() !== null };
}

/**
 * Back from the provider's page: reads the outcome of the creator's pending session without waiting for the webhook
 * (which may be late, or unreachable in development).
 */
export async function refreshKyc(userId: string) {
  await requireFlag("kycVerification");
  const creator = await requireCreator(userId);
  const pending = await prisma.kycSession.findFirst({ where: { creatorId: creator.id, status: "PENDING" }, orderBy: { createdAt: "desc" } });
  if (pending && Object.hasOwn(PROVIDERS, pending.provider)) {
    await rateLimit(`kyc-refresh:${userId}`, 30, 3_600_000);
    await applyOutcome(pending.id, await provider(pending.provider).fetchOutcome(pending.externalId));
  }
  return kycState(await prisma.creator.findUniqueOrThrow({ where: { id: creator.id } }));
}

/**
 * Webhook of a provider: authenticated by its signature, then the outcome is read back from the provider's API. The provider
 * has one webhook for all its workflows: a session that isn't a creator's KYC may be a member's age check (age-verification.ts).
 */
export async function handleKycWebhook(name: string, rawBody: string, headers: Headers) {
  const p = provider(name);
  const externalId = p.webhookSession(rawBody, headers);
  if (!externalId) throw new AppError("INVALID_SIGNATURE", "Invalid signature.");
  const session = await prisma.kycSession.findUnique({ where: { provider_externalId: { provider: name, externalId } } });
  if (session) return applyOutcome(session.id, await p.fetchOutcome(externalId));
  // Neither (another environment sharing the provider account): acknowledged, nothing to do.
  await handleAgeWebhook(name, externalId);
}

/**
 * Records a session's outcome. APPROVED verifies the creator; a session that was APPROVED and no longer is (declined on
 * review, verification expired at the provider) takes the verification back.
 */
async function applyOutcome(sessionId: string, status: KycStatus) {
  await prisma.$transaction(async (tx) => {
    const [s] = await tx.$queryRaw<{ creatorId: string; status: KycStatus }[]>`SELECT "creatorId", "status"::text AS "status" FROM "KycSession" WHERE "id" = ${sessionId} FOR UPDATE`;
    if (!s || s.status === status) return;
    await tx.kycSession.update({ where: { id: sessionId }, data: { status } });
    if (status === "APPROVED") {
      await tx.creator.updateMany({ where: { id: s.creatorId, kycVerifiedAt: null }, data: { kycVerifiedAt: new Date() } });
    } else if (s.status === "APPROVED") {
      await tx.creator.update({ where: { id: s.creatorId }, data: { kycVerifiedAt: null } });
    }
  });
}

/**
 * Account deletion: erases the creator's verifications at their provider, once our rows are gone. Best effort: a failure is
 * logged for a manual erasure in the provider's console, it does not block the deletion.
 */
export async function eraseKycSessions(sessions: { provider: string; externalId: string }[]) {
  await Promise.all(sessions.map(eraseKycSession));
}

/** Erases one verification at its provider: true once done (or when no known provider holds it), false on failure (logged). */
export async function eraseKycSession(s: { provider: string; externalId: string }): Promise<boolean> {
  if (!Object.hasOwn(PROVIDERS, s.provider)) return true;
  try {
    await PROVIDERS[s.provider]().deleteSession(s.externalId);
    return true;
  } catch (e) {
    console.error(`KYC erasure failed (${s.provider} ${s.externalId})`, e);
    return false;
  }
}
