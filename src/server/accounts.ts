import { Prisma } from "@/generated/prisma/client";
import { asLocale, type Locale } from "@/i18n/config";
import { termsVersionFor } from "@/lib/legal/company";
import { assertMayRegister, claimInvitation, invitation, markAccessUsed, sendBetaWelcome } from "./access-requests";
import { prisma } from "./db";
import { AppError } from "./errors";
import { requireFlag } from "./flags";
import { inBackground } from "./background";
import { appUrl, mails, sendMail } from "./mail";
import { assertStrongPassword, hashPassword, verifyPassword } from "./password";
import { referrerForSignup, rewardReferral } from "./referrals";
import { newToken, sha256 } from "./session";
import { createUser } from "./users";

const VERIFY_TTL_MS = 24 * 3_600_000;
const RESET_TTL_MS = 3_600_000;

export const normalizeEmail = (e: string) => e.trim().toLowerCase();

/**
 * Age verification: as long as no provider is plugged in, AGE_VERIFICATION=mock (development
 * only) marks as adult an account that declared it and whose email is verified.
 * TODO: replace with an Arcom-compliant provider.
 */
const ageMock = () => process.env.AGE_VERIFICATION === "mock" && process.env.NODE_ENV !== "production";

/** An address was just verified: its referrer earns their credits. A failure there never blocks the sign-up or the sign-in. */
const rewardReferrer = (userId: string) => rewardReferral(userId).catch((e) => { console.error("referral reward failed", e); });

async function issueToken(userId: string, purpose: "VERIFY_EMAIL" | "RESET_PASSWORD", ttlMs: number) {
  const token = newToken();
  await prisma.$transaction([
    prisma.emailToken.deleteMany({ where: { userId, purpose, usedAt: null } }),
    prisma.emailToken.create({ data: { userId, purpose, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMs) } }),
  ]);
  return token;
}

async function consumeToken(token: string, purpose: "VERIFY_EMAIL" | "RESET_PASSWORD") {
  const row = await prisma.emailToken.findUnique({ where: { tokenHash: sha256(token) } });
  if (!row || row.purpose !== purpose || row.usedAt || row.expiresAt <= new Date()) {
    throw new AppError("INVALID_TOKEN", "This link is invalid or has expired.");
  }
  const claimed = await prisma.emailToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count === 0) throw new AppError("INVALID_TOKEN", "This link is invalid or has expired.");
  return row.userId;
}

async function sendVerification(user: { id: string; email: string; locale: string }) {
  const token = await issueToken(user.id, "VERIFY_EMAIL", VERIFY_TTL_MS);
  await sendMail(mails.verify(user.email, `${appUrl()}/api/auth/verify-email?token=${token}`, asLocale(user.locale)));
}

/** The verification email, sent after the answer (see background.ts): its timing and failures never depend on the address. */
const sendVerificationLater = (user: { id: string; email: string; locale: string }) => inBackground("verification email", () => sendVerification(user));

type SignUp = {
  email: string; username: string; password: string; acceptTerms: boolean; adult: boolean; locale?: Locale; inviteToken?: string | null;
  /** Code of the referral link the person came through (cookie), if any. */
  referralCode?: string | null;
};

/**
 * Creates an account. Returns the new user's id when it is ready to use right away (created from a beta invitation: the
 * invitation link already proved the address), or null when a confirmation email was sent.
 * During the closed beta (INVITE_ONLY=1 or the `beta` flag), the address must have been approved (see access-requests.ts).
 */
export async function register(input: SignUp): Promise<string | null> {
  if (!input.acceptTerms || !input.adult) {
    throw new AppError("CONSENT_REQUIRED", "You must be 18 and accept the terms to create an account.");
  }
  if (input.inviteToken) return registerInvited(input, input.inviteToken);
  const email = normalizeEmail(input.email);
  assertStrongPassword(input.password, email);
  // Before looking the address up: during the closed beta an unapproved address is refused whether or not it has an account.
  await assertMayRegister(email);

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    // Same response, status and (roughly) time as a new account, so as not to reveal which addresses have one: a taken username
    // is refused the same way, the password is hashed all the same, and the link is sent after the answer.
    if (await prisma.user.findUnique({ where: { username: input.username }, select: { id: true } })) {
      throw new AppError("USERNAME_TAKEN", "This username is already taken.");
    }
    await hashPassword(input.password);
    if (!existing.emailVerifiedAt && existing.passwordHash) sendVerificationLater(existing);
    return null;
  }
  const referredById = await referrerForSignup(email, input.referralCode);
  const now = new Date();
  let user;
  try {
    user = await createUser({ email, username: input.username });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new AppError("USERNAME_TAKEN", "This username is already taken.");
    }
    throw e;
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(input.password), locale: input.locale ?? "en", termsAcceptedAt: now, termsVersion: termsVersionFor(input.locale ?? "en"), adultDeclaredAt: now, referredById },
  });
  await markAccessUsed(email, user.id);
  sendVerificationLater({ ...user, locale: input.locale ?? "en" });
  void sendBetaWelcome(email);
  return null;
}

/** Account created from a beta invitation: the invited address is used (whatever was typed), already verified. */
async function registerInvited(input: SignUp, token: string) {
  const invite = await invitation(token);
  if (!invite) throw new AppError("INVALID_TOKEN", "This invitation is invalid, already used or expired.");
  assertStrongPassword(input.password, invite.email);
  const passwordHash = await hashPassword(input.password);
  const now = new Date();
  try {
    const userId = await prisma.$transaction(async (tx) => {
      const { id: requestId, email } = await claimInvitation(tx, token);
      const referredById = await referrerForSignup(email, input.referralCode, tx);
      const user = await createUser({ email, username: input.username, ageVerifiedAt: ageMock() ? now : null }, tx);
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash, locale: input.locale ?? "en", emailVerifiedAt: now, termsAcceptedAt: now, termsVersion: termsVersionFor(input.locale ?? "en"), adultDeclaredAt: now, referredById },
      });
      await tx.accessRequest.update({ where: { id: requestId }, data: { userId: user.id } });
      return user.id;
    });
    await rewardReferrer(userId);
    void sendBetaWelcome(invite.email);
    return userId;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      if (JSON.stringify(e.meta ?? {}).includes("email")) throw new AppError("INVALID_TOKEN", "This invitation is invalid, already used or expired.");
      throw new AppError("USERNAME_TAKEN", "This username is already taken.");
    }
    throw e;
  }
}

export async function verifyEmail(token: string) {
  const userId = await consumeToken(token, "VERIFY_EMAIL");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  await prisma.user.update({
    where: { id: userId },
    data: {
      emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
      ageVerifiedAt: user.ageVerifiedAt ?? (ageMock() && user.adultDeclaredAt ? new Date() : null),
    },
  });
  await rewardReferrer(userId);
}

/** Silent for an unknown, verified or Google-only address; the link leaves after the answer (same timing either way). */
export async function resendVerification(emailRaw: string) {
  const user = await prisma.user.findUnique({ where: { email: normalizeEmail(emailRaw) } });
  if (user && !user.emailVerifiedAt && user.passwordHash) sendVerificationLater(user);
}

export function assertNotBanned(user: { bannedAt: Date | null; deletedAt?: Date | null }) {
  // A closed account whose erasure waits for a legal hold keeps its address: it answers like an unknown account.
  if (user.deletedAt) throw new AppError("INVALID_CREDENTIALS", "Incorrect email or password.");
  if (user.bannedAt) throw new AppError("ACCOUNT_BANNED", "This account has been suspended by a moderator.");
}

export async function login(emailRaw: string, password: string) {
  const user = await prisma.user.findUnique({ where: { email: normalizeEmail(emailRaw) } });
  const ok = await verifyPassword(password, user?.passwordHash ?? null);
  if (!user || !ok) throw new AppError("INVALID_CREDENTIALS", "Incorrect email or password.");
  assertNotBanned(user);
  if (!user.emailVerifiedAt) throw new AppError("EMAIL_NOT_VERIFIED", "First confirm your email address using the link we sent you.");
  return user;
}

/**
 * Only verified addresses get the 1-hour link. The token and the email are made after the answer: an unknown address and a known
 * one get the same status in the same time (one lookup), and a mail server failure no longer shows for known addresses only.
 */
export async function requestPasswordReset(emailRaw: string) {
  const user = await prisma.user.findUnique({ where: { email: normalizeEmail(emailRaw) } });
  if (!user || !user.emailVerifiedAt) return;
  inBackground("password reset email", async () => {
    const token = await issueToken(user.id, "RESET_PASSWORD", RESET_TTL_MS);
    await sendMail(mails.reset(user.email, `${appUrl()}/?reset=${token}`, asLocale(user.locale)));
  });
}

export async function resetPassword(token: string, password: string) {
  const userId = await consumeToken(token, "RESET_PASSWORD");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  assertStrongPassword(password, user.email);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(password), emailVerifiedAt: user.emailVerifiedAt ?? new Date() } }),
    prisma.session.deleteMany({ where: { userId } }), // signs out all devices
    prisma.apiToken.deleteMany({ where: { userId } }),
  ]);
  if (!user.emailVerifiedAt) await rewardReferrer(userId);
}

export type GoogleProfile = { sub: string; email: string; emailVerified: boolean; name?: string };

/** Signs in (or creates / links) the account matching a Google identity. `consent` = "18 years old + Terms" box ticked. */
export async function loginWithGoogle(g: GoogleProfile, consent: boolean, referralCode?: string | null) {
  if (!g.emailVerified) throw new AppError("EMAIL_NOT_VERIFIED", "Your Google address is not verified.");
  const email = normalizeEmail(g.email);

  const byGoogle = await prisma.user.findUnique({ where: { googleId: g.sub } });
  if (byGoogle) { assertNotBanned(byGoogle); return byGoogle; }

  const byEmail = await prisma.user.findUnique({ where: { email } });
  if (byEmail) {
    assertNotBanned(byEmail);
    if (byEmail.googleId && byEmail.googleId !== g.sub) throw new AppError("INVALID_CREDENTIALS", "This account is linked to another Google identity.");
    const linked = await prisma.user.update({
      where: { id: byEmail.id },
      data: {
        googleId: g.sub,
        emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date(),
        // A never-verified password account may have been created by a third party with this address: we invalidate its password.
        passwordHash: byEmail.emailVerifiedAt ? byEmail.passwordHash : null,
        ageVerifiedAt: byEmail.ageVerifiedAt ?? (ageMock() && byEmail.adultDeclaredAt ? new Date() : null),
      },
    });
    if (!byEmail.emailVerifiedAt) await rewardReferrer(linked.id);
    return linked;
  }

  await requireFlag("signups");
  if (!consent) throw new AppError("CONSENT_REQUIRED", "You must be 18 and accept the terms to create an account.");
  await assertMayRegister(email);
  const referredById = await referrerForSignup(email, referralCode);
  const now = new Date();
  const base = (g.name ?? email.split("@")[0]).toLowerCase().replace(/[^a-z0-9_]+/g, "").slice(0, 16) || "membre";
  for (let i = 0; i < 5; i++) {
    const username = i === 0 && !(await prisma.user.findUnique({ where: { username: base } })) ? base : `${base}${Math.floor(1000 + Math.random() * 9000)}`;
    try {
      const user = await createUser({ email, username });
      // The invitation is used up by this account (User.email is unique, so it can't serve twice).
      await markAccessUsed(email, user.id);
      const created = await prisma.user.update({
        where: { id: user.id },
        data: { googleId: g.sub, emailVerifiedAt: now, termsAcceptedAt: now, termsVersion: termsVersionFor(user.locale), adultDeclaredAt: now, ageVerifiedAt: ageMock() ? now : null, referredById },
      });
      await rewardReferrer(created.id);
      void sendBetaWelcome(email);
      return created;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    }
  }
  throw new AppError("USERNAME_TAKEN", "Couldn't create a username, try again.");
}

/** Development only: instant test account, email and adulthood already validated. */
export async function createDevAccount() {
  if (process.env.NODE_ENV === "production") throw new AppError("NOT_FOUND");
  const id = Math.random().toString(36).slice(2, 8);
  const now = new Date();
  const user = await createUser({ email: `dev-${id}@onlycase.local`, username: `dev_${id}`, ageVerifiedAt: now });
  return prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: now, termsAcceptedAt: now, termsVersion: termsVersionFor(user.locale), adultDeclaredAt: now } });
}
