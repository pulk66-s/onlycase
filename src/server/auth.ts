import { cookies, headers } from "next/headers";
import { cookieLocale, isOfferedLocale, LOCALE_COOKIE, memberLocale, type Locale } from "@/i18n/config";
import { prisma } from "./db";
import { AppError } from "./errors";
import { countryOfHeaders } from "./geo";
import { rememberCountry } from "./jurisdiction";
import { enabledLocales } from "./locales";
import { createSession, deleteSession, findSessionUser, SESSION_DAYS, sha256 } from "./session";
import { isSuperAdmin, mayModerate, promoteIfSuperAdmin, requisitionAccess } from "./super-admin";
import { CHALLENGE_TTL_MS, createChallenge, moderationLocked, twoFactorRequired } from "./two-factor";

export const SESSION_COOKIE = "oc_session";
/** A sign-in waiting for its two-factor code (flag twoFactor): only sent to the code step. */
export const TWO_FACTOR_COOKIE = "oc_2fa";
const TWO_FACTOR_PATH = "/api/auth/two-factor";
const cookieBase = () => ({ httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" });

/**
 * Opens a session for this user and sets the cookie (httpOnly, SameSite=Lax). A browser without a usable language
 * cookie gets one (see `settleMemberLocale`), so a member signing in on a new device finds the interface in their language.
 */
export async function startSession(userId: string, req?: Request, { twoFactor = false }: { twoFactor?: boolean } = {}) {
  const { token, expiresAt } = await createSession(userId, twoFactor ? new Date() : undefined);
  (await cookies()).set(SESSION_COOKIE, token, { ...cookieBase(), expires: expiresAt, maxAge: SESSION_DAYS * 86_400 });
  if (req) await settleMemberLocale(userId, req);
}

/** The password (or Google) step passed for an account with 2FA: a pending sign-in in the `oc_2fa` cookie, no session yet. */
export async function startTwoFactorChallenge(userId: string, method: "password" | "google") {
  const token = await createChallenge(userId, method);
  (await cookies()).set(TWO_FACTOR_COOKIE, token, { ...cookieBase(), path: TWO_FACTOR_PATH, maxAge: CHALLENGE_TTL_MS / 1000 });
}

export async function twoFactorChallengeToken() {
  return (await cookies()).get(TWO_FACTOR_COOKIE)?.value;
}

export async function clearTwoFactorChallenge() {
  (await cookies()).set(TWO_FACTOR_COOKIE, "", { ...cookieBase(), path: TWO_FACTOR_PATH, maxAge: 0 });
}

/** The current session (cookie): its id, when it was opened and whether it passed two-factor authentication; null without one. */
export async function currentSession() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return prisma.session.findUnique({ where: { tokenHash: sha256(token) }, select: { id: true, createdAt: true, twoFactorAt: true } });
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

/**
 * Signed-in user (valid session, verified email), otherwise null.
 *
 * `clearStaleCookie`, for `GET /api/me` only (the app's bootstrap call): a session cookie the server no longer knows
 * (expired, revoked by a password change or a sign-out elsewhere, deleted account) is cleared on the response
 * (`Max-Age=0`). While `oc_session` is set, the bare-path rewrites keep the visitor on English instead of following
 * their browser's language (src/i18n/rewrites.ts). A session that exists but whose member may not sign in yet (email not
 * verified, banned) is kept. Not on every route: a request still in flight with the old token after a password change
 * or a new sign-in (message polling…) could land after the new cookie and delete it.
 */
export async function getCurrentUser({ clearStaleCookie = false }: { clearStaleCookie?: boolean } = {}) {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const user = await findSessionUser(token);
  if (!user) {
    if (clearStaleCookie) jar.set(SESSION_COOKIE, "", { ...cookieBase(), maxAge: 0 });
    return null;
  }
  if (!user.emailVerifiedAt || user.bannedAt || user.deletedAt) return null;
  await followLocation(user);
  const member = await promoteIfSuperAdmin(user);
  // Flag twoFactor: a moderator whose session did not pass 2FA has member rights only (every `mayModerate` sees a member).
  if (mayModerate(member) && (await moderationLocked(member.id, sha256(token)))) return { ...member, twoFactorLocked: true as boolean };
  return member as typeof member & { twoFactorLocked?: boolean };
}

/**
 * Rules by country (src/lib/jurisdiction.ts) follow where the member is: the country of this request becomes the account's
 * lastCountry before the route runs (written only when it changed). Nothing when the country is unknown.
 */
async function followLocation(user: { id: string; lastCountry: string | null }) {
  let country: string | null = null;
  try {
    country = countryOfHeaders(await headers());
  } catch {
    return; // outside a request
  }
  if (!country || country === user.lastCountry) return;
  await rememberCountry(user.id, country);
  user.lastCountry = country;
}

export async function requireUser(options?: { clearStaleCookie?: boolean }) {
  const user = await getCurrentUser(options);
  if (!user) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  return user;
}

/**
 * Moderator-only endpoints. Anyone else gets the same answer as for a route that does not exist. While the `twoFactor` flag is
 * on, a moderator whose current session did not pass two-factor authentication gets TWO_FACTOR_REQUIRED (403), which sends
 * them to set it up (or to sign in again with their code).
 */
export async function requireAdmin() {
  const user = await requireUser();
  if (!mayModerate({ email: user.email, role: user.role })) throw new AppError("NOT_FOUND");
  if (user.twoFactorLocked) throw await twoFactorRequired(user.id);
  return user;
}

/** Reserved to the SUPER_ADMIN_EMAIL account itself (not every ADMIN, even in development); 2FA as for `requireAdmin`. */
export async function requireSuperAdmin() {
  const user = await requireUser();
  if (!isSuperAdmin(user.email)) throw new AppError("NOT_FOUND");
  if (user.twoFactorLocked) throw await twoFactorRequired(user.id);
  return user;
}

/** Requisitions, legal holds and exports for an authority: the super admin (any ADMIN while SUPER_ADMIN_EMAIL is unset); 2FA as for `requireAdmin`. */
export async function requireRequisitionAccess() {
  const user = await requireUser();
  if (!requisitionAccess(user).allowed) throw new AppError("NOT_FOUND");
  if (user.twoFactorLocked) throw await twoFactorRequired(user.id);
  return user;
}
