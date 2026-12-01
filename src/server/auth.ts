import { cookies } from "next/headers";
import { isLocale, LOCALE_COOKIE } from "@/i18n/config";
import { prisma } from "./db";
import { AppError } from "./errors";
import { enabledLocales } from "./locales";
import { createSession, deleteSession, findSessionUser, SESSION_DAYS } from "./session";
import { isSuperAdmin, mayModerate, promoteIfSuperAdmin } from "./super-admin";

export const SESSION_COOKIE = "oc_session";
const cookieBase = () => ({ httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" });

/**
 * Opens a session for this user and sets the cookie (httpOnly, SameSite=Lax). A browser without a language cookie yet
 * gets the account's language, so a member signing in on a new device finds the interface in their language.
 */
export async function startSession(userId: string) {
  const { token, expiresAt } = await createSession(userId);
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, { ...cookieBase(), expires: expiresAt, maxAge: SESSION_DAYS * 86_400 });
  if (jar.get(LOCALE_COOKIE) === undefined) {
    const { locale } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { locale: true } });
    if (isLocale(locale) && (await enabledLocales()).includes(locale)) jar.set(LOCALE_COOKIE, locale, { path: "/", maxAge: 365 * 86_400, sameSite: "lax" });
  }
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await deleteSession(token);
  jar.set(SESSION_COOKIE, "", { ...cookieBase(), maxAge: 0 });
}

/** Signed-in user (valid session, verified email), otherwise null. */
export async function getCurrentUser() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const user = await findSessionUser(token);
  return user?.emailVerifiedAt && !user.bannedAt ? promoteIfSuperAdmin(user) : null;
}

export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  return user;
}

/** Moderator-only endpoints. Anyone else gets the same answer as for a route that does not exist. */
export async function requireAdmin() {
  const user = await requireUser();
  if (!mayModerate(user)) throw new AppError("NOT_FOUND");
  return user;
}

/** Reserved to the SUPER_ADMIN_EMAIL account itself (not every ADMIN, even in development). */
export async function requireSuperAdmin() {
  const user = await requireUser();
  if (!isSuperAdmin(user.email)) throw new AppError("NOT_FOUND");
  return user;
}
