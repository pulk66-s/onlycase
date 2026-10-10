import { Prisma } from "@/generated/prisma/client";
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
 * Vérification d'âge : tant qu'aucun prestataire n'est branché, AGE_VERIFICATION=mock (développement
 * uniquement) marque comme majeur un compte qui l'a déclaré et dont l'e-mail est vérifié.
 * TODO: remplacer par un prestataire conforme Arcom.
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
    throw new AppError("INVALID_TOKEN", "Ce lien est invalide ou a expiré.");
  }
  const claimed = await prisma.emailToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count === 0) throw new AppError("INVALID_TOKEN", "Ce lien est invalide ou a expiré.");
  return row.userId;
}

async function sendVerification(user: { id: string; email: string }) {
  const token = await issueToken(user.id, "VERIFY_EMAIL", VERIFY_TTL_MS);
  await sendMail(mails.verify(user.email, `${appUrl()}/api/auth/verify-email?token=${token}`));
}

export async function register(input: { email: string; username: string; password: string; acceptTerms: boolean; adult: boolean }) {
  const email = normalizeEmail(input.email);
  if (!input.acceptTerms || !input.adult) {
    throw new AppError("CONSENT_REQUIRED", "Tu dois avoir 18 ans et accepter les conditions pour créer un compte.");
  }
  assertStrongPassword(input.password, email);

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    // Réponse identique dans tous les cas pour ne pas révéler quelles adresses ont un compte.
    if (!existing.emailVerifiedAt && existing.passwordHash) await sendVerification(existing);
    return;
  }
  const now = new Date();
  let user;
  try {
    user = await createUser({ email, username: input.username });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      throw new AppError("USERNAME_TAKEN", "Ce pseudo est déjà pris.");
    }
    throw e;
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(input.password), termsAcceptedAt: now, adultDeclaredAt: now },
  });
  await sendVerification(user);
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

export async function login(emailRaw: string, password: string) {
  const user = await prisma.user.findUnique({ where: { email: normalizeEmail(emailRaw) } });
  const ok = await verifyPassword(password, user?.passwordHash ?? null);
  if (!user || !ok) throw new AppError("INVALID_CREDENTIALS", "E-mail ou mot de passe incorrect.");
  if (!user.emailVerifiedAt) throw new AppError("EMAIL_NOT_VERIFIED", "Confirme d'abord ton adresse e-mail grâce au lien que nous t'avons envoyé.");
  return user;
}

export async function requestPasswordReset(emailRaw: string) {
  const user = await prisma.user.findUnique({ where: { email: normalizeEmail(emailRaw) } });
  if (!user || !user.emailVerifiedAt) return;
  const token = await issueToken(user.id, "RESET_PASSWORD", RESET_TTL_MS);
  await sendMail(mails.reset(user.email, `${appUrl()}/?reset=${token}`));
}

export async function resetPassword(token: string, password: string) {
  const userId = await consumeToken(token, "RESET_PASSWORD");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  assertStrongPassword(password, user.email);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(password), emailVerifiedAt: user.emailVerifiedAt ?? new Date() } }),
    prisma.session.deleteMany({ where: { userId } }), // déconnecte tous les appareils
  ]);
}

export type GoogleProfile = { sub: string; email: string; emailVerified: boolean; name?: string };

/** Connecte (ou crée / lie) le compte correspondant à une identité Google. `consent` = case « 18 ans + CGU » cochée. */
export async function loginWithGoogle(g: GoogleProfile, consent: boolean) {
  if (!g.emailVerified) throw new AppError("EMAIL_NOT_VERIFIED", "Ton adresse Google n'est pas vérifiée.");
  const email = normalizeEmail(g.email);

  const byGoogle = await prisma.user.findUnique({ where: { googleId: g.sub } });
  if (byGoogle) return byGoogle;

  const byEmail = await prisma.user.findUnique({ where: { email } });
  if (byEmail) {
    if (byEmail.googleId && byEmail.googleId !== g.sub) throw new AppError("INVALID_CREDENTIALS", "Ce compte est lié à une autre identité Google.");
    return prisma.user.update({
      where: { id: byEmail.id },
      data: {
        googleId: g.sub,
        emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date(),
        // Un compte à mot de passe jamais vérifié a pu être créé par un tiers avec cette adresse : on invalide son mot de passe.
        passwordHash: byEmail.emailVerifiedAt ? byEmail.passwordHash : null,
        ageVerifiedAt: byEmail.ageVerifiedAt ?? (ageMock() && byEmail.adultDeclaredAt ? new Date() : null),
      },
    });
  }

  if (!consent) throw new AppError("CONSENT_REQUIRED", "Tu dois avoir 18 ans et accepter les conditions pour créer un compte.");
  const now = new Date();
  const base = (g.name ?? email.split("@")[0]).toLowerCase().replace(/[^a-z0-9_]+/g, "").slice(0, 16) || "membre";
  for (let i = 0; i < 5; i++) {
    const username = i === 0 && !(await prisma.user.findUnique({ where: { username: base } })) ? base : `${base}${Math.floor(1000 + Math.random() * 9000)}`;
    try {
      const user = await createUser({ email, username });
      return await prisma.user.update({
        where: { id: user.id },
        data: { googleId: g.sub, emailVerifiedAt: now, termsAcceptedAt: now, adultDeclaredAt: now, ageVerifiedAt: ageMock() ? now : null },
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    }
  }
  throw new AppError("USERNAME_TAKEN", "Impossible de créer un pseudo, réessaie.");
}

/** Développement uniquement : compte de test instantané, e-mail et majorité déjà validés. */
export async function createDevAccount() {
  if (process.env.NODE_ENV === "production") throw new AppError("NOT_FOUND");
  const id = Math.random().toString(36).slice(2, 8);
  const now = new Date();
  const user = await createUser({ email: `dev-${id}@onlycase.local`, username: `dev_${id}`, ageVerifiedAt: now });
  return prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: now, termsAcceptedAt: now, adultDeclaredAt: now } });
}
