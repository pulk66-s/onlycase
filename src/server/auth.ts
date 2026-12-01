import { cookies } from "next/headers";
import { cookieLocale, isOfferedLocale, LOCALE_COOKIE, memberLocale, type Locale } from "@/i18n/config";
import { prisma } from "./db";
import { AppError } from "./errors";
import { enabledLocales } from "./locales";
import { createSession, deleteSession, findSessionUser, SESSION_DAYS } from "./session";
import { isSuperAdmin, mayModerate, promoteIfSuperAdmin } from "./super-admin";

export const SESSION_COOKIE = "oc_session";
const cookieBase = () => ({ httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" });

/**
 * Opens a session for this user and sets the cookie (httpOnly, SameSite=Lax). A browser without a usable language
 * cookie gets one (see `settleMemberLocale`), so a member signing in on a new device finds the interface in their language.
 */
export async function startSession(userId: string, req?: Request) {
  const { token, expiresAt } = await createSession(userId);
  (await cookies()).set(SESSION_COOKIE, token, { ...cookieBase(), expires: expiresAt, maxAge: SESSION_DAYS * 86_400 });
  if (req) await settleMemberLocale(userId, req);
}

/** The one-year `oc_locale` cookie. */
export async function setLocaleCookie(locale: Locale) {
  (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", maxAge: 365 * 86_400, sameSite: "lax" });
}

/**
 * A signed-in member's language when the browser has no usable `oc_locale` (none, unknown, or a language whose flag is
 * now off): `memberLocale` (the browser's language if offered, else the account's), stored in both the cookie and
 * `User.locale`. A valid cookie is the member's explicit choice and is left alone. Returns the chosen language, or null
 * when the cookie was already fine.
 */
export async function settleMemberLocale(userId: string, req: Request, stored?: string): Promise<Locale | null> {
  const enabled = await enabledLocales();
  if (isOfferedLocale(cookieLocale(req.headers.get("cookie")), enabled)) return null;
  const current = stored ?? (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { locale: true } })).locale;
  const locale = memberLocale(req.headers.get("accept-language"), current, enabled);
  if (locale !== current) await prisma.user.update({ where: { id: userId }, data: { locale } });
  await setLocaleCookie(locale);
  return locale;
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
