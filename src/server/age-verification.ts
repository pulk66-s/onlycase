import type { KycStatus } from "@/generated/prisma/client";
import type { Locale } from "@/i18n/config";
import { prisma } from "./db";
import { AppError } from "./errors";
import { requireFlag } from "./flags";
import type { KycProvider } from "./kyc";
import { diditAgeProvider } from "./kyc-didit";
import { rateLimit } from "./ratelimit";
import { withinBudget } from "./verification-budget";

/**
 * Members' age verification at an external provider. The member is sent from their profile to the provider's hosted page
 * (age estimation from a selfie, or an ID document); the provider then calls the shared KYC webhook (kyc.ts dispatches the
 * sessions it doesn't know here) and we read the outcome back from its API. Only the outcome is stored (AgeCheckSession),
 * and an approved session sets User.ageVerifiedAt, which jurisdiction.ts's ageOk asks for while the `ageVerification` flag
 * is on.
 *
 * AGE_VERIFICATION picks the provider: "mock" (development only, adult as soon as the email is verified, see accounts.ts),
 * or a name of PROVIDERS. Each new session draws on the provider's monthly budget (verification-budget.ts).
 */
const PROVIDERS: Record<string, () => KycProvider> = { didit: diditAgeProvider };

/** A pending session is reused for this long rather than opening (and paying for) a new one at each click. */
const REUSE_PENDING_MS = 3_600_000;

/** Name of the configured provider, or null (mock or nothing configured: the member cannot start a verification). */
export function ageProviderName(): string | null {
  const name = process.env.AGE_VERIFICATION ?? "";
  return Object.hasOwn(PROVIDERS, name) ? name : null;
}

function provider(name: string): KycProvider {
  if (!Object.hasOwn(PROVIDERS, name)) throw new AppError("AGE_PROVIDER_UNAVAILABLE", "Age verification is not available yet.");
  return PROVIDERS[name]();
}

/** Starts (or resumes) the member's age verification: the URL of the provider's page to send them to. */
export async function startAgeVerification(userId: string, locale: Locale): Promise<{ url: string }> {
  await requireFlag("ageVerification");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, ageVerifiedAt: true } });
  if (user.ageVerifiedAt) throw new AppError("AGE_ALREADY_VERIFIED", "Your age is already verified.");
  const name = ageProviderName();
  if (!name) throw new AppError("AGE_PROVIDER_UNAVAILABLE", "Age verification is not available yet.");

  const pending = await prisma.ageCheckSession.findFirst({
    where: { userId, provider: name, status: "PENDING", createdAt: { gt: new Date(Date.now() - REUSE_PENDING_MS) } },
    orderBy: { createdAt: "desc" },
  });
  if (pending) return { url: pending.url };

  await rateLimit(`age:${userId}`, 5, 86_400_000);
  const returnUrl = `${process.env.APP_URL ?? "http://localhost:3000"}/#age`;
  return withinBudget(name, "age", async () => {
    const session = await provider(name).createSession({ reference: userId, email: user.email, locale, returnUrl });
    await prisma.ageCheckSession.create({ data: { userId, provider: name, externalId: session.externalId, url: session.url } });
    return { url: session.url };
  });
}

/** Status shown on the profile: verified, or the latest session's (null = never started). */
export async function ageCheckState(user: { id: string; ageVerifiedAt: Date | null }) {
  const last = user.ageVerifiedAt ? null : await prisma.ageCheckSession.findFirst({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, select: { status: true } });
  return { ageCheckStatus: user.ageVerifiedAt ? ("APPROVED" as KycStatus) : (last?.status ?? null), ageCheckAvailable: ageProviderName() !== null };
}

/**
 * Back from the provider's page: reads the outcome of the member's pending session without waiting for the webhook
 * (which may be late, or unreachable in development).
 */
export async function refreshAgeVerification(userId: string) {
  await requireFlag("ageVerification");
  const pending = await prisma.ageCheckSession.findFirst({ where: { userId, status: "PENDING" }, orderBy: { createdAt: "desc" } });
  if (pending && Object.hasOwn(PROVIDERS, pending.provider)) {
    await rateLimit(`age-refresh:${userId}`, 30, 3_600_000);
    await applyOutcome(pending.id, await provider(pending.provider).fetchOutcome(pending.externalId));
  }
  return ageCheckState(await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, ageVerifiedAt: true } }));
}

/**
 * A provider's webhook about a session that isn't a KYC one (kyc.ts authenticated the call already): applies the outcome if
 * it is one of our age checks. False when we don't know the session (another environment sharing the provider account).
 */
export async function handleAgeWebhook(name: string, externalId: string): Promise<boolean> {
  if (!Object.hasOwn(PROVIDERS, name)) return false;
  const session = await prisma.ageCheckSession.findUnique({ where: { provider_externalId: { provider: name, externalId } } });
  if (!session) return false;
  await applyOutcome(session.id, await provider(name).fetchOutcome(externalId));
  return true;
}

/**
 * Records a session's outcome. APPROVED verifies the member's age; a session that was APPROVED and no longer is (declined on
 * review at the provider) takes the verification back.
 */
async function applyOutcome(sessionId: string, status: KycStatus) {
  await prisma.$transaction(async (tx) => {
    const [s] = await tx.$queryRaw<{ userId: string; status: KycStatus }[]>`SELECT "userId", "status"::text AS "status" FROM "AgeCheckSession" WHERE "id" = ${sessionId} FOR UPDATE`;
    if (!s || s.status === status) return;
    await tx.ageCheckSession.update({ where: { id: sessionId }, data: { status } });
    if (status === "APPROVED") {
      await tx.user.updateMany({ where: { id: s.userId, ageVerifiedAt: null, deletedAt: null }, data: { ageVerifiedAt: new Date() } });
    } else if (s.status === "APPROVED") {
      await tx.user.update({ where: { id: s.userId }, data: { ageVerifiedAt: null } });
    }
  });
}

/**
 * Account deletion: erases the member's age checks at their provider, once our rows are gone. Best effort: a failure is
 * logged for a manual erasure in the provider's console, it does not block the deletion.
 */
export async function eraseAgeCheckSessions(sessions: { provider: string; externalId: string }[]) {
  await Promise.all(sessions.map(eraseAgeCheckSession));
}

/** Erases one age check at its provider: true once done (or when no known provider holds it), false on failure (logged). */
export async function eraseAgeCheckSession(s: { provider: string; externalId: string }): Promise<boolean> {
  if (!Object.hasOwn(PROVIDERS, s.provider)) return true;
  try {
    await PROVIDERS[s.provider]().deleteSession(s.externalId);
    return true;
  } catch (e) {
    console.error(`Age check erasure failed (${s.provider} ${s.externalId})`, e);
    return false;
  }
}
