import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "./db";

export const SESSION_DAYS = 30;
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

/** Constant-time equality of two secrets (the time doesn't tell how many leading characters matched); different lengths are refused. */
export function sameSecret(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** `twoFactorAt`: the sign-in passed two-factor authentication (its code step). */
export async function createSession(userId: string, twoFactorAt?: Date) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await prisma.session.create({ data: { tokenHash: sha256(token), userId, expiresAt, ...(twoFactorAt ? { twoFactorAt } : {}) } });
  return { token, expiresAt };
}

/** Session user, or null if the token is unknown or expired. */
export async function findSessionUser(token: string) {
  const s = await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!s) return null;
  if (s.expiresAt <= new Date()) {
    await prisma.session.delete({ where: { id: s.id } }).catch(() => {});
    return null;
  }
  return s.user;
}

export async function deleteSession(token: string) {
  await prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
}
