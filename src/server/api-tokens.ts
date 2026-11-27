import type { User } from "@/generated/prisma/client";
import { prisma } from "./db";
import { AppError } from "./errors";
import { newToken, sha256 } from "./session";
import { mayModerate, promoteIfSuperAdmin } from "./super-admin";

/**
 * Access tokens for the MCP endpoint. A token carries scopes; the account's own state (verified, not banned, not deleted, still a
 * moderator) is checked again on every call, so a token never outlives the rights of its owner.
 */
/** "admin:read": moderation queues and the beta feeds; "admin:write": change the status of a feedback or a feature request. */
export const API_SCOPES = ["read", "admin:read", "admin:write"] as const;
export type ApiScope = (typeof API_SCOPES)[number];
const isAdminScope = (s: ApiScope) => s.startsWith("admin:");

export const TOKEN_PREFIX = "oc_pat_";
export const DEFAULT_TOKEN_DAYS = 90;
export const MAX_TOKENS_PER_USER = 10;
/** lastUsedAt is written at most once a minute per token, not on every call. */
const TOUCH_MS = 60_000;

export async function createApiToken(userId: string, input: { name: string; scopes: ApiScope[]; days?: number }) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const name = input.name.trim().slice(0, 60);
  if (!name) throw new AppError("INVALID_INPUT", "Give the token a name.");
  const scopes = [...new Set(input.scopes)];
  if (scopes.length === 0 || scopes.some((s) => !API_SCOPES.includes(s))) throw new AppError("INVALID_INPUT", "Unknown scope.");
  if (scopes.some(isAdminScope) && !mayModerate(await promoteIfSuperAdmin(user))) throw new AppError("FORBIDDEN", "Only moderators can get an admin token.");
  const days = Math.floor(input.days ?? DEFAULT_TOKEN_DAYS);
  if (days < 1 || days > 365) throw new AppError("INVALID_INPUT", "A token lasts between 1 and 365 days.");
  if ((await prisma.apiToken.count({ where: { userId } })) >= MAX_TOKENS_PER_USER) {
    throw new AppError("INVALID_INPUT", "Too many tokens: revoke one first.");
  }

  const token = TOKEN_PREFIX + newToken();
  const row = await prisma.apiToken.create({
    data: { userId, name, scopes, tokenHash: sha256(token), expiresAt: new Date(Date.now() + days * 86_400_000) },
  });
  return { token, id: row.id, name: row.name, scopes: row.scopes, expiresAt: row.expiresAt };
}

export async function listApiTokens(userId: string) {
  return prisma.apiToken.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, scopes: true, lastUsedAt: true, expiresAt: true, createdAt: true },
  });
}

export async function revokeApiToken(userId: string, id: string) {
  const { count } = await prisma.apiToken.deleteMany({ where: { id, userId } });
  if (count === 0) throw new AppError("NOT_FOUND");
}

export type ApiCaller = { user: User; tokenId: string; scopes: ApiScope[] };

/** `Authorization: Bearer oc_pat_…` → the caller, or UNAUTHENTICATED. Same refusals as a web session (getCurrentUser). */
/**
 * Admin write routes: the moderator's session, or `Authorization: Bearer oc_pat_…` with the admin:write scope (an outside tool
 * such as the owner's my_world dashboard). A token without that scope gets the same answer as a route that does not exist.
 */
export async function requireAdminWriter(authorization: string | null, sessionAdmin: () => Promise<User>): Promise<User> {
  if (!authorization) return sessionAdmin();
  const caller = await authenticateBearer(authorization);
  if (!caller.scopes.includes("admin:write")) throw new AppError("NOT_FOUND");
  return caller.user;
}

export async function authenticateBearer(authorization: string | null): Promise<ApiCaller> {
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token?.startsWith(TOKEN_PREFIX)) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  const row = await prisma.apiToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!row || row.expiresAt <= new Date()) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  if (!row.user.emailVerifiedAt || row.user.bannedAt || row.user.deletedAt) throw new AppError("UNAUTHENTICATED", "Sign in to continue.");

  const user = await promoteIfSuperAdmin(row.user);
  // An admin scope only counts while the account may still moderate (SUPER_ADMIN_EMAIL can move to someone else).
  const scopes = (row.scopes as ApiScope[]).filter((s) => API_SCOPES.includes(s) && (!isAdminScope(s) || mayModerate(user)));
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > TOUCH_MS) {
    await prisma.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  }
  return { user, tokenId: row.id, scopes };
}
