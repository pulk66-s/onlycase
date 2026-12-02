import type { User } from "@/generated/prisma/client";
import { type Client, recordConnectionThrottled } from "./connection-log";
import { prisma } from "./db";
import { AppError } from "./errors";
import { ipBucket, rateLimit } from "./ratelimit";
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
/** Unknown tokens per address (its /64 for IPv6) in 15 minutes, before the next ones are answered 429 instead of 401. */
export const BAD_TOKENS_PER_IP = 30;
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
export async function requireAdminWriter(authorization: string | null, sessionAdmin: () => Promise<User>, client?: Client): Promise<User> {
  if (!authorization) return sessionAdmin();
  const caller = await authenticateBearer(authorization, client);
  if (!caller.scopes.includes("admin:write")) throw new AppError("NOT_FOUND");
  return caller.user;
}

/**
 * The caller behind `Authorization: Bearer oc_pat_…`. With `client` (the request's address and browser), the use of the token is
 * a connection for the LCEN log (src/server/connection-log.ts): at most one row an hour per owner, address and outcome, written
 * along with lastUsedAt or when the address changes; a refused token is logged only when it is one of ours (expired, or its account can no longer sign in).
 */
export async function authenticateBearer(authorization: string | null, client?: Client): Promise<ApiCaller> {
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  // Only failures count against the address, so a valid token is never slowed down by someone else's guesses from the same network.
  const unknown = async () => {
    if (client) await rateLimit(`bearer-fail:${ipBucket(client.ip)}`, BAD_TOKENS_PER_IP, 900_000);
    return new AppError("UNAUTHENTICATED", "Sign in to continue.");
  };
  if (!token?.startsWith(TOKEN_PREFIX)) throw await unknown();
  // Looked up by its SHA-256 (tokens are stored hashed): nothing is compared character by character.
  const row = await prisma.apiToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!row) throw await unknown();
  const refused = row.expiresAt <= new Date() ? "TOKEN_EXPIRED" : (!row.user.emailVerifiedAt || row.user.bannedAt || row.user.deletedAt) ? "ACCOUNT_UNAVAILABLE" : null;
  if (refused) {
    if (client) await recordConnectionThrottled(client, { method: "token", success: false, userId: row.userId, reason: refused });
    throw new AppError("UNAUTHENTICATED", "Sign in to continue.");
  }

  const user = await promoteIfSuperAdmin(row.user);
  // An admin scope only counts while the account may still moderate (SUPER_ADMIN_EMAIL can move to someone else).
  const scopes = (row.scopes as ApiScope[]).filter((s) => API_SCOPES.includes(s) && (!isAdminScope(s) || mayModerate(user)));
  const touch = !row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > TOUCH_MS;
  if (touch) await prisma.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  // Logged with lastUsedAt, and also as soon as the token shows up from another address (even within the minute).
  if (client && (touch || lastLoggedIp.get(row.id) !== client.ip)) {
    lastLoggedIp.set(row.id, client.ip);
    await recordConnectionThrottled(client, { method: "token", success: true, userId: row.userId });
  }
  return { user, tokenId: row.id, scopes };
}

/** Last address each token was seen from on this instance (a token changing address is logged at once). */
const lastLoggedIp = new Map<string, string>();
