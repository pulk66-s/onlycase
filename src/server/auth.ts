import { cookies } from "next/headers";
import { AppError } from "./errors";
import { createSession, deleteSession, findSessionUser, SESSION_DAYS } from "./session";

export const SESSION_COOKIE = "oc_session";
const cookieBase = () => ({ httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" });

/** Ouvre une session pour cet utilisateur et dépose le cookie (httpOnly, SameSite=Lax). */
export async function startSession(userId: string) {
  const { token, expiresAt } = await createSession(userId);
  (await cookies()).set(SESSION_COOKIE, token, { ...cookieBase(), expires: expiresAt, maxAge: SESSION_DAYS * 86_400 });
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await deleteSession(token);
  jar.set(SESSION_COOKIE, "", { ...cookieBase(), maxAge: 0 });
}

/** Utilisateur connecté (session valide, e-mail vérifié), sinon null. */
export async function getCurrentUser() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const user = await findSessionUser(token);
  return user?.emailVerifiedAt ? user : null;
}

export async function requireUser() {
  const user = await getCurrentUser();
  if (!user) throw new AppError("UNAUTHENTICATED", "Connecte-toi pour continuer.");
  return user;
}
