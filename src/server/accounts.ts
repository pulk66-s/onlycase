import { Prisma } from "@/generated/prisma/client";
import { asLocale, type Locale } from "@/i18n/config";
import { TERMS_VERSION } from "@/lib/legal/company";
import { assertMayRegister } from "./access-requests";
import { prisma } from "./db";
import { AppError } from "./errors";
import { appUrl, mails, sendMail } from "./mail";
import { assertStrongPassword, hashPassword, verifyPassword } from "./password";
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

export async function register(input: { email: string; username: string; password: string; acceptTerms: boolean; adult: boolean; locale?: Locale }) {
  const email = normalizeEmail(input.email);
  if (!input.acceptTerms || !input.adult) {
    throw new AppError("CONSENT_REQUIRED", "You must be 18 and accept the terms to create an account.");
  }
  assertStrongPassword(input.password, email);

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    // Same response in every case so as not to reveal which addresses have an account.
    if (!existing.emailVerifiedAt && existing.passwordHash) await sendVerification(existing);
    return;
  }
  await assertMayRegister(email);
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
    data: { passwordHash: await hashPassword(input.password), locale: input.locale ?? "en", termsAcceptedAt: now, termsVersion: TERMS_VERSION, adultDeclaredAt: now },
  });
  await sendVerification({ ...user, locale: input.locale ?? "en" });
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
}

export async function resendVerification(emailRaw: string) {
  const user = await prisma.user.findUnique({ where: { email: normalizeEmail(emailRaw) } });
  if (user && !user.emailVerifiedAt && user.passwordHash) await sendVerification(user);
}

export function assertNotBanned(user: { bannedAt: Date | null }) {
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

export async function requestPasswordReset(emailRaw: string) {
  const user = await prisma.user.findUnique({ where: { email: normalizeEmail(emailRaw) } });
  if (!user || !user.emailVerifiedAt) return;
  const token = await issueToken(user.id, "RESET_PASSWORD", RESET_TTL_MS);
  await sendMail(mails.reset(user.email, `${appUrl()}/?reset=${token}`, asLocale(user.locale)));
}

export async function resetPassword(token: string, password: string) {
  const userId = await consumeToken(token, "RESET_PASSWORD");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  assertStrongPassword(password, user.email);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(password), emailVerifiedAt: user.emailVerifiedAt ?? new Date() } }),
    prisma.session.deleteMany({ where: { userId } }), // signs out all devices
  ]);
}

export type GoogleProfile = { sub: string; email: string; emailVerified: boolean; name?: string };

/** Signs in (or creates / links) the account matching a Google identity. `consent` = "18 years old + Terms" box ticked. */
export async function loginWithGoogle(g: GoogleProfile, consent: boolean) {
  if (!g.emailVerified) throw new AppError("EMAIL_NOT_VERIFIED", "Your Google address is not verified.");
  const email = normalizeEmail(g.email);

  const byGoogle = await prisma.user.findUnique({ where: { googleId: g.sub } });
  if (byGoogle) { assertNotBanned(byGoogle); return byGoogle; }

  const byEmail = await prisma.user.findUnique({ where: { email } });
  if (byEmail) {
    assertNotBanned(byEmail);
    if (byEmail.googleId && byEmail.googleId !== g.sub) throw new AppError("INVALID_CREDENTIALS", "This account is linked to another Google identity.");
    return prisma.user.update({
      where: { id: byEmail.id },
      data: {
        googleId: g.sub,
        emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date(),
        // A never-verified password account may have been created by a third party with this address: we invalidate its password.
        passwordHash: byEmail.emailVerifiedAt ? byEmail.passwordHash : null,
        ageVerifiedAt: byEmail.ageVerifiedAt ?? (ageMock() && byEmail.adultDeclaredAt ? new Date() : null),
      },
    });
  }

  if (!consent) throw new AppError("CONSENT_REQUIRED", "You must be 18 and accept the terms to create an account.");
  await assertMayRegister(email);
  const now = new Date();
  const base = (g.name ?? email.split("@")[0]).toLowerCase().replace(/[^a-z0-9_]+/g, "").slice(0, 16) || "membre";
  for (let i = 0; i < 5; i++) {
    const username = i === 0 && !(await prisma.user.findUnique({ where: { username: base } })) ? base : `${base}${Math.floor(1000 + Math.random() * 9000)}`;
    try {
      const user = await createUser({ email, username });
      return await prisma.user.update({
        where: { id: user.id },
        data: { googleId: g.sub, emailVerifiedAt: now, termsAcceptedAt: now, termsVersion: TERMS_VERSION, adultDeclaredAt: now, ageVerifiedAt: ageMock() ? now : null },
      });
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
  return prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: now, termsAcceptedAt: now, termsVersion: TERMS_VERSION, adultDeclaredAt: now } });
}
