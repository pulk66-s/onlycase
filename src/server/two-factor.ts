import { loadNamedKeyring, open, ReleaseCryptoError, seal, type Keyring } from "@/lib/release-crypto";
import {
  base32Encode, isRecoveryCode, isTotpCode, matchStep, newRecoveryCode, newSecret, normalizeCode, otpauthUri, RECOVERY_CODES, recoveryHash,
} from "@/lib/totp";
import { prisma } from "./db";
import { AppError } from "./errors";
import { isEnabled } from "./flags";
import { log } from "./moderation";
import { limitIp, rateLimit } from "./ratelimit";
import { newToken, sha256 } from "./session";
import { mayModerate } from "./super-admin";

/**
 * Two-factor authentication (flag `twoFactor`, off by default): TOTP (RFC 6238: 6 digits, 30 s, SHA-1, src/lib/totp.ts).
 *
 * - Enrolment: a 160-bit secret, shown once as base32 and as an otpauth:// URI, stored encrypted (AES-256-GCM, the model
 *   releases' `seal`, under TWO_FACTOR_KEY; old keys in TWO_FACTOR_KEYS_PREVIOUS). It is activated by a first valid code,
 *   which also gives the 10 single-use recovery codes (shown once, stored as SHA-256).
 * - Sign-in: after the password (or Google), an account with 2FA gets a pending challenge (TwoFactorChallenge, token in the
 *   `oc_2fa` cookie, 10 minutes) instead of a session; POST /api/auth/two-factor with a code opens the session.
 * - A code is accepted for the current 30-second step or its neighbours (clock drift), and only for a step later than the
 *   last one accepted (`lastStep`): the same code never works twice. Attempts are limited per account and per address.
 * - Moderators (`mayModerate`) must have it on to use the moderation routes while the flag is on (`requireAdmin`).
 * - While the flag is off nothing here is read: sign-in, sessions and the moderation routes are exactly as before.
 *
 * The Rust twin is rust/crates/identity/src/two_factor.rs.
 */

export const CHALLENGE_TTL_MS = 10 * 60_000;
export const CODE_ATTEMPTS_PER_ACCOUNT = 8;
export const CODE_ATTEMPTS_PER_IP = 30;
const WINDOW_MS = 900_000;

export const twoFactorKeyring = (env: Record<string, string | undefined> = process.env): Keyring =>
  loadNamedKeyring("TWO_FACTOR_KEY", "TWO_FACTOR_KEYS_PREVIOUS", env);

const secretAad = (keyId: string, userId: string) => Buffer.from(["onlycase-2fa-secret-v1", keyId, userId].join("\n"), "utf8");

export function encryptSecret(secret: Buffer, userId: string, keyring: Keyring) {
  if (!keyring.current) throw unavailable();
  return { keyId: keyring.current.id, secret: seal(keyring.current.key, secret, secretAad(keyring.current.id, userId)) };
}

export function decryptSecret(row: { keyId: string; secret: Uint8Array; userId: string }, keyring: Keyring): Buffer {
  const key = keyring.keys.get(row.keyId);
  if (!key) throw new ReleaseCryptoError();
  return open(key.key, Buffer.from(row.secret), secretAad(row.keyId, row.userId));
}

const unavailable = () =>
  new AppError("TWO_FACTOR_UNAVAILABLE", "Two-factor authentication is not available right now (no encryption key is configured on the server). Try again later.");
const invalidCode = () => new AppError("INVALID_CODE", "Invalid code. Check your authenticator app (or use a recovery code) and try again.");

/** Is two-factor authentication on for this account (enrolment confirmed)? */
export async function hasTwoFactor(userId: string) {
  return (await prisma.twoFactor.count({ where: { userId, enabledAt: { not: null } } })) > 0;
}

/** Sign-in: does this account need a code after its password (flag on and 2FA on)? */
export async function needsSecondFactor(userId: string) {
  return (await isEnabled("twoFactor")) && (await hasTwoFactor(userId));
}

/** `requireAdmin`: while the flag is on, a moderator without 2FA is sent to set it up (their member routes keep working). */
export async function assertModeratorTwoFactor(user: { id: string }) {
  if ((await isEnabled("twoFactor")) && !(await hasTwoFactor(user.id))) {
    throw new AppError("TWO_FACTOR_REQUIRED", "Moderators must turn on two-factor authentication first: Profile → Account settings → Two-factor authentication.");
  }
}

/** Code attempts: per account and per address (sign-in, activation, deactivation). */
export async function limitCodeAttempts(req: Request, userId: string) {
  await rateLimit(`2fa-ip:${limitIp(req)}`, CODE_ATTEMPTS_PER_IP, WINDOW_MS);
  await rateLimit(`2fa:${userId}`, CODE_ATTEMPTS_PER_ACCOUNT, WINDOW_MS);
}

/** Settings: the account's state. `available`: the server has a key (enrolment possible); `required`: the member moderates. */
export async function twoFactorStatus(user: { id: string; email: string; role: string }) {
  const row = await prisma.twoFactor.findUnique({ where: { userId: user.id }, select: { enabledAt: true } });
  const recoveryCodesLeft = row?.enabledAt ? await prisma.twoFactorRecoveryCode.count({ where: { userId: user.id, usedAt: null } }) : 0;
  return { enabled: !!row?.enabledAt, enabledAt: row?.enabledAt ?? null, recoveryCodesLeft, available: twoFactorKeyring().current !== null, required: mayModerate(user) };
}

/** Starts (or restarts) an enrolment: a new secret, waiting for its first code. */
export async function startEnrolment(user: { id: string; email: string }, keyring = twoFactorKeyring()) {
  if (!keyring.current) throw unavailable();
  const existing = await prisma.twoFactor.findUnique({ where: { userId: user.id }, select: { enabledAt: true } });
  if (existing?.enabledAt) throw new AppError("INVALID_INPUT", "Two-factor authentication is already on.");
  const secret = newSecret();
  const sealed = encryptSecret(secret, user.id, keyring);
  await prisma.twoFactor.upsert({
    where: { userId: user.id },
    create: { userId: user.id, ...sealed },
    update: { ...sealed, enabledAt: null, lastStep: null, createdAt: new Date() },
  });
  return { secret: base32Encode(secret), uri: otpauthUri(secret, user.email) };
}

/**
 * Checks a TOTP code against the stored secret and burns its time step (a code of that step or an earlier one is refused
 * from now on). `pending`: the enrolment's row (not enabled yet) instead of an active one.
 */
async function acceptTotp(userId: string, code: string, pending: boolean, keyring: Keyring, now: number) {
  const row = await prisma.twoFactor.findUnique({ where: { userId } });
  if (!row || (pending ? row.enabledAt !== null : row.enabledAt === null)) return false;
  let secret: Buffer;
  try {
    secret = decryptSecret(row, keyring);
  } catch {
    throw unavailable();
  }
  const step = matchStep(secret, code, now);
  secret.fill(0);
  if (step === null) return false;
  const { count } = await prisma.twoFactor.updateMany({
    where: { userId, enabledAt: pending ? null : { not: null }, OR: [{ lastStep: null }, { lastStep: { lt: step } }] },
    data: { lastStep: step },
  });
  return count === 1;
}

/** Uses one recovery code (single use). */
async function acceptRecoveryCode(userId: string, code: string) {
  const { count } = await prisma.twoFactorRecoveryCode.updateMany({ where: { userId, codeHash: recoveryHash(code), usedAt: null }, data: { usedAt: new Date() } });
  return count === 1;
}

/** A code of an active 2FA: a 6-digit TOTP code or a recovery code. Throws INVALID_CODE otherwise. */
export async function checkSecondFactor(userId: string, raw: string, keyring = twoFactorKeyring(), now = Date.now()) {
  const code = normalizeCode(raw);
  const ok = isTotpCode(code) ? await acceptTotp(userId, code, false, keyring, now) : isRecoveryCode(code) ? await acceptRecoveryCode(userId, code) : false;
  if (!ok) throw invalidCode();
}

/** Confirms the enrolment with a first code: 2FA is on, and the 10 recovery codes are returned (the only time they are shown). */
export async function confirmEnrolment(userId: string, raw: string, keyring = twoFactorKeyring(), now = Date.now()) {
  const code = normalizeCode(raw);
  if (!isTotpCode(code)) throw invalidCode();
  const pending = await prisma.twoFactor.findUnique({ where: { userId }, select: { enabledAt: true } });
  if (!pending) throw new AppError("INVALID_INPUT", "Start the setup again: no two-factor setup is in progress.");
  if (pending.enabledAt) throw new AppError("INVALID_INPUT", "Two-factor authentication is already on.");
  if (!(await acceptTotp(userId, code, true, keyring, now))) throw invalidCode();
  const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
  await prisma.$transaction([
    prisma.twoFactor.update({ where: { userId }, data: { enabledAt: new Date() } }),
    prisma.twoFactorRecoveryCode.deleteMany({ where: { userId } }),
    prisma.twoFactorRecoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: recoveryHash(c) })) }),
  ]);
  return codes;
}

/** Turns 2FA off with a current code (or a recovery code): the secret, the recovery codes and pending sign-ins are deleted. */
export async function disableTwoFactor(userId: string, raw: string, keyring = twoFactorKeyring(), now = Date.now()) {
  if (!(await hasTwoFactor(userId))) throw new AppError("INVALID_INPUT", "Two-factor authentication is not on.");
  await checkSecondFactor(userId, raw, keyring, now);
  await removeTwoFactor(userId);
}

async function removeTwoFactor(userId: string) {
  const [, , removed] = await prisma.$transaction([
    prisma.twoFactorRecoveryCode.deleteMany({ where: { userId } }),
    prisma.twoFactorChallenge.deleteMany({ where: { userId } }),
    prisma.twoFactor.deleteMany({ where: { userId } }),
  ]);
  return removed.count > 0;
}

/**
 * The super admin resets a member's 2FA (lost phone and recovery codes): everything is deleted, the member signs in with their
 * password alone and may set it up again. Journaled (RESET_TWO_FACTOR). Returns whether there was anything to reset.
 */
export async function resetTwoFactor(adminId: string, userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
  if (!user) throw new AppError("NOT_FOUND");
  const removed = await removeTwoFactor(userId);
  if (removed) await log(prisma, adminId, "RESET_TWO_FACTOR", "user", userId, user.username);
  return removed;
}

/** A pending sign-in: the token for the `oc_2fa` cookie. Expired challenges (anyone's) are swept on the way. */
export async function createChallenge(userId: string, method: "password" | "google") {
  await prisma.twoFactorChallenge.deleteMany({ where: { OR: [{ expiresAt: { lt: new Date() } }, { userId }] } });
  const token = newToken();
  await prisma.twoFactorChallenge.create({ data: { tokenHash: sha256(token), userId, method, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) } });
  return token;
}

const expiredSignIn = () => new AppError("INVALID_TOKEN", "Your sign-in has expired. Log in again.");

/** The pending sign-in behind a token, or INVALID_TOKEN (unknown, expired). */
export async function findChallenge(token: string | undefined) {
  if (!token) throw expiredSignIn();
  const c = await prisma.twoFactorChallenge.findUnique({ where: { tokenHash: sha256(token) } });
  if (!c || c.expiresAt <= new Date()) throw expiredSignIn();
  return c;
}

/** Ends a pending sign-in (once: a second use of the same token fails). The account must still be allowed to sign in. */
export async function consumeChallenge(id: string, userId: string) {
  const { count } = await prisma.twoFactorChallenge.deleteMany({ where: { id } });
  if (count !== 1) throw expiredSignIn();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { emailVerifiedAt: true, bannedAt: true, deletedAt: true } });
  if (!user || !user.emailVerifiedAt || user.bannedAt || user.deletedAt) throw expiredSignIn();
}
