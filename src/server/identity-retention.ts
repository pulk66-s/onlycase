import { loadNamedKeyring, open, ReleaseCryptoError, seal, type Keyring } from "@/lib/release-crypto";
import { RETENTION_DAYS } from "@/lib/retention";
import { prisma } from "./db";
import { AppError } from "./errors";
import { isEnabled } from "./flags";

/**
 * Identity of closed accounts (flag `retainDeletedIdentity`, off by default; docs/RETENTION.md).
 *
 * French law (LCEN art. 6-II, decree no. 2021-1362) may require a host to keep, after an account is closed, what the member
 * gave at sign-up. With the flag on, `deleteAccount` writes, in its own transaction and from the row read before the
 * pseudonymisation, one `RetainedIdentity` row: e-mail address, username, Google identifier, account creation date and, for a
 * creator, the handle and display name (never the password hash), as JSON encrypted with AES-256-GCM (the model releases'
 * `seal`) under IDENTITY_RETENTION_KEY (old keys in IDENTITY_RETENTION_KEYS_PREVIOUS), bound to the key id and the user id.
 *
 * - Never blocks an erasure: flag on but the key missing or invalid, the account is deleted all the same, nothing is kept,
 *   and an `[identity-retention]` error line is logged (the journal_errors monitor check counts it, docs/MONITORING.md).
 *   `reportIdentityRetentionKey` says the same at start-up and every hour, before any deletion happens.
 * - Read only on the server, by `npm run identity:reveal -- --user <id> --reason "<text>"` (prisma/identity-reveal.ts):
 *   refused without a reason, journaled as IDENTITY_REVEAL (the reason as the note, never the decrypted data).
 * - Purged by the daily retention purge RETENTION_DAYS.retainedIdentity days after `deletedAt` (src/server/retention.ts).
 *
 * The Rust twin is rust/crates/identity/src/identity_retention.rs (same table, same JSON, same authenticated data).
 */

export const KEY_NAME = "IDENTITY_RETENTION_KEY";
export const PREVIOUS_KEYS_NAME = "IDENTITY_RETENTION_KEYS_PREVIOUS";
const LOG = "[identity-retention]";

export const identityRetentionKeyring = (env: Record<string, string | undefined> = process.env): Keyring =>
  loadNamedKeyring(KEY_NAME, PREVIOUS_KEYS_NAME, env);

/** What is kept, and nothing else. `createdAt` is the account's creation date (ISO 8601). */
export type RetainedIdentityPayload = {
  email: string;
  username: string;
  googleId: string | null;
  createdAt: string;
  creator: { handle: string; displayName: string } | null;
};

const aad = (keyId: string, userId: string) => Buffer.from(["onlycase-retained-identity-v1", keyId, userId].join("\n"), "utf8");

/** The payload of a user row as read before the pseudonymisation. */
export const payloadOf = (
  user: { email: string; username: string; googleId: string | null; createdAt: Date },
  creator: { handle: string; displayName: string } | null,
): RetainedIdentityPayload => ({
  email: user.email,
  username: user.username,
  googleId: user.googleId,
  createdAt: user.createdAt.toISOString(),
  creator: creator ? { handle: creator.handle, displayName: creator.displayName } : null,
});

export function encryptIdentity(payload: RetainedIdentityPayload, userId: string, keyring: Keyring) {
  if (!keyring.current) throw new Error("No identity retention key configured");
  const { id, key } = keyring.current;
  return { keyId: id, ciphertext: seal(key, Buffer.from(JSON.stringify(payload), "utf8"), aad(id, userId)) };
}

/** Any failure (unknown key id, wrong key, tampered row, row of another user) → ReleaseCryptoError. */
export function decryptIdentity(row: { userId: string; keyId: string; ciphertext: Uint8Array }, keyring: Keyring): RetainedIdentityPayload {
  const key = keyring.keys.get(row.keyId);
  if (!key) throw new ReleaseCryptoError();
  return JSON.parse(open(key.key, Buffer.from(row.ciphertext), aad(row.keyId, row.userId)).toString("utf8")) as RetainedIdentityPayload;
}

/**
 * `deleteAccount`: the row to write in its transaction, or null (flag off, or no usable key: then the error is logged and
 * the deletion goes on). Never throws because of the key.
 */
export async function retainedIdentityRow(
  userId: string,
  payload: RetainedIdentityPayload,
  deletedAt: Date,
  keyring: Keyring = identityRetentionKeyring(),
) {
  if (!(await isEnabled("retainDeletedIdentity"))) return null;
  if (!keyring.current) {
    console.error(`${LOG} ${keyring.problem}: account ${userId} was erased without its identity being retained (flag retainDeletedIdentity is on).`);
    return null;
  }
  return { userId, deletedAt, ...encryptIdentity(payload, userId, keyring) };
}

/**
 * The flag is on but the key is missing or invalid (or a previous key is malformed): one `[identity-retention]` error line
 * each, ids and positions only, never key material. Nothing while the flag is off. Run at start-up and every hour.
 */
export async function reportIdentityRetentionKey(keyring: Keyring = identityRetentionKeyring()): Promise<string[]> {
  if (!(await isEnabled("retainDeletedIdentity"))) return [];
  const lines: string[] = [];
  if (keyring.problem) lines.push(`flag retainDeletedIdentity is on but ${keyring.problem}: closed accounts are erased without their identity being retained.`);
  if (keyring.skipped.length) lines.push(`${PREVIOUS_KEYS_NAME} entry ${keyring.skipped.join(", ")} ignored (malformed or weak key).`);
  for (const l of lines) console.error(`${LOG} ${l}`);
  return lines;
}

/** At most this many characters of the reason go into the journal's note. */
export const REASON_MAX = 300;

/**
 * `npm run identity:reveal`: decrypts the identity kept for the pseudonymised account `userId`. Refused without a reason;
 * every reading is journaled first (IDENTITY_REVEAL, author "system", the reason as the note; never the decrypted data).
 */
export async function revealIdentity(opts: { userId: string; reason: string }, keyring: Keyring = identityRetentionKeyring()) {
  const reason = opts.reason.trim();
  if (!reason) throw new AppError("INVALID_INPUT", "A reason is required (--reason \"<requisition reference, case…>\").");
  const row = await prisma.retainedIdentity.findUnique({ where: { userId: opts.userId } });
  if (!row) throw new AppError("NOT_FOUND", `No retained identity for account ${opts.userId} (never kept, or purged after ${RETENTION_DAYS.retainedIdentity} days).`);
  await prisma.moderationLog.create({
    data: { adminId: null, action: "IDENTITY_REVEAL", targetType: "user", targetId: row.userId, targetLabel: "Retained identity", note: reason.slice(0, REASON_MAX) },
  });
  return { deletedAt: row.deletedAt, identity: decryptIdentity(row, keyring) };
}
