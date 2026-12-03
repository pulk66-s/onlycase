import { loadNamedKeyring, open, ReleaseCryptoError, seal, type Keyring } from "@/lib/release-crypto";
import {
  base32Encode, isRecoveryCode, isTotpCode, matchStep, newRecoveryCode, newSecret, normalizeCode, otpauthUri, RECOVERY_CODES, recoveryHash,
} from "@/lib/totp";
import { prisma } from "./db";
import { AppError } from "./errors";
import { isEnabled } from "./flags";
import { log } from "./moderation";
import { verifyPassword } from "./password";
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
 * - The session opened by the code step (or the one the enrolment was made from) is marked `Session.twoFactorAt`. While the
 *   flag is on, a moderator's session without it (or an account without 2FA) has member rights only: `requireAdmin` answers
 *   TWO_FACTOR_REQUIRED and every `mayModerate` check sees a member (`twoFactorLocked`, set by `getCurrentUser`). Bearer API
 *   tokens are not sessions: their admin scopes are unchanged.
 * - Turning it on or off needs a fresh proof of identity: the password, or for an account without one (Google) a session
 *   opened less than 10 minutes ago. Turning it on signs out every other session of the account.
 * - While the flag is off nothing here is read: sign-in, sessions and the moderation routes are exactly as before.
 *
 * The Rust twin is rust/crates/identity/src/two_factor.rs.
 */

export const CHALLENGE_TTL_MS = 10 * 60_000;
export const CODE_ATTEMPTS_PER_ACCOUNT = 8;
/** On top of the 8 per 15 minutes: at most 30 code attempts per account and per day. */
export const CODE_ATTEMPTS_PER_ACCOUNT_PER_DAY = 30;
export const CODE_ATTEMPTS_PER_IP = 30;
/** Turning 2FA on or off without a password (Google account): the session must be this recent. */
export const REAUTH_WINDOW_MS = 10 * 60_000;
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

/**
 * `getCurrentUser`: does this moderator's session lack two-factor authentication while the flag is on (session not marked,
 * or the account has no 2FA any more)? Then they have member rights only. `tokenHash`: the session's.
 */
export async function moderationLocked(userId: string, tokenHash: string) {
  if (!(await isEnabled("twoFactor"))) return false;
  const session = await prisma.session.findUnique({ where: { tokenHash }, select: { twoFactorAt: true } });
  return !session?.twoFactorAt || !(await hasTwoFactor(userId));
}

/** `requireAdmin` for a moderator whose session is locked: set 2FA up, or sign in again with the code. */
export async function twoFactorRequired(userId: string) {
  return (await hasTwoFactor(userId))
    ? new AppError("TWO_FACTOR_REQUIRED", "Log in again with your two-factor code to use the moderation tools.")
    : new AppError("TWO_FACTOR_REQUIRED", "Moderators must turn on two-factor authentication first: Profile → Account settings → Two-factor authentication.");
}

/** Code attempts of an account: 8 per 15 minutes and 30 per day. */
export async function limitAccountCodeAttempts(userId: string) {
  await rateLimit(`2fa:${userId}`, CODE_ATTEMPTS_PER_ACCOUNT, WINDOW_MS);
  await rateLimit(`2fa-day:${userId}`, CODE_ATTEMPTS_PER_ACCOUNT_PER_DAY, 86_400_000);
}

/** Code attempts: per address, then per account (sign-in, activation, deactivation). */
export async function limitCodeAttempts(req: Request, userId: string) {
  await rateLimit(`2fa-ip:${limitIp(req)}`, CODE_ATTEMPTS_PER_IP, WINDOW_MS);
  await limitAccountCodeAttempts(userId);
}

/**
 * Setting the FIRST password of an account without one (Google), while the flag is on: a password would then be enough to
 * turn 2FA on, so it needs the same proof as turning it on (a session opened less than 10 minutes ago). Flag off, or an
 * account that already has a password (checked by `changePassword`): nothing.
 */
export async function assertFirstPasswordAllowed(userId: string, session: { createdAt: Date } | null, now = Date.now()) {
  if (!(await isEnabled("twoFactor"))) return;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (user && !user.passwordHash) await assertReauthenticated(userId, undefined, session, now);
}

/**
 * Turning 2FA on or off: the account's password again, or, for an account without one (Google sign-in), a session opened
 * less than 10 minutes ago. A stolen session alone can't change it. REAUTHENTICATION_REQUIRED (403) otherwise.
 */
export async function assertReauthenticated(userId: string, password: string | undefined, session: { createdAt: Date } | null, now = Date.now()) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (user?.passwordHash) {
    if (!password || !(await verifyPassword(password, user.passwordHash))) throw new AppError("REAUTHENTICATION_REQUIRED", "Incorrect password.");
    return;
  }
  if (!session || now - session.createdAt.getTime() > REAUTH_WINDOW_MS) {
    throw new AppError("REAUTHENTICATION_REQUIRED", "For your security, log in again, then change two-factor authentication within 10 minutes.");
  }
}

/** Settings: the account's state. `available`: the server has a key (enrolment possible); `required`: the member moderates. */
export async function twoFactorStatus(user: { id: string; email: string; role: string }) {
  const row = await prisma.twoFactor.findUnique({ where: { userId: user.id }, select: { enabledAt: true } });
  const recoveryCodesLeft = row?.enabledAt ? await prisma.twoFactorRecoveryCode.count({ where: { userId: user.id, usedAt: null } }) : 0;
  // `required`: the account's role, even while its session is locked (mayModerate of the bare role).
  return { enabled: !!row?.enabledAt, enabledAt: row?.enabledAt ?? null, recoveryCodesLeft, available: twoFactorKeyring().current !== null, required: mayModerate({ email: user.email, role: user.role }) };
}

/**
 * Starts (or restarts) an enrolment: a new secret, waiting for its first code. One statement: an enabled secret is never
 * overwritten, even by a setup racing the activation (the upsert only updates a row that is still pending).
 */
export async function startEnrolment(user: { id: string; email: string }, keyring = twoFactorKeyring()) {
  if (!keyring.current) throw unavailable();
  const secret = newSecret();
  const sealed = encryptSecret(secret, user.id, keyring);
  const rows = await prisma.$queryRaw<{ userId: string }[]>`
    INSERT INTO "TwoFactor" ("userId", "secret", "keyId") VALUES (${user.id}, ${sealed.secret}, ${sealed.keyId})
    ON CONFLICT ("userId") DO UPDATE SET "secret" = EXCLUDED."secret", "keyId" = EXCLUDED."keyId", "lastStep" = NULL, "createdAt" = CURRENT_TIMESTAMP
    WHERE "TwoFactor"."enabledAt" IS NULL
    RETURNING "userId"`;
  if (rows.length !== 1) throw new AppError("INVALID_INPUT", "Two-factor authentication is already on.");
  return { secret: base32Encode(secret), uri: otpauthUri(secret, user.email) };
}

/** The time step a TOTP code matches for this row's secret (current ±1), or null. */
function stepOf(row: { keyId: string; secret: Uint8Array; userId: string }, code: string, keyring: Keyring, now: number) {
  let secret: Buffer;
  try {
    secret = decryptSecret(row, keyring);
  } catch {
    throw unavailable();
  }
  const step = matchStep(secret, code, now);
  secret.fill(0);
  return step;
}

/** Checks a TOTP code of an active 2FA and burns its time step (a code of that step or an earlier one is refused from now on). */
async function acceptTotp(userId: string, code: string, keyring: Keyring, now: number) {
  const row = await prisma.twoFactor.findUnique({ where: { userId } });
  if (!row || row.enabledAt === null) return false;
  const step = stepOf(row, code, keyring, now);
  if (step === null) return false;
  const { count } = await prisma.twoFactor.updateMany({
    where: { userId, enabledAt: { not: null }, OR: [{ lastStep: null }, { lastStep: { lt: step } }] },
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
  const ok = isTotpCode(code) ? await acceptTotp(userId, code, keyring, now) : isRecoveryCode(code) ? await acceptRecoveryCode(userId, code) : false;
  if (!ok) throw invalidCode();
}

/**
 * Confirms the enrolment with a first code: 2FA is on, and the 10 recovery codes are returned (the only time they are shown).
 * The code's step is burnt and `enabledAt` set by one conditional update on the very secret the code was checked against (a
 * setup restarted meanwhile makes it fail). `sessionId`: the session it is done from, marked as passed 2FA; every other
 * session of the account is signed out (bearer API tokens are kept).
 */
export async function confirmEnrolment(userId: string, raw: string, sessionId: string | null, keyring = twoFactorKeyring(), now = Date.now()) {
  const code = normalizeCode(raw);
  if (!isTotpCode(code)) throw invalidCode();
  const row = await prisma.twoFactor.findUnique({ where: { userId } });
  if (!row) throw new AppError("INVALID_INPUT", "Start the setup again: no two-factor setup is in progress.");
  if (row.enabledAt) throw new AppError("INVALID_INPUT", "Two-factor authentication is already on.");
  const step = stepOf(row, code, keyring, now);
  if (step === null) throw invalidCode();
  const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
  const at = new Date();
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.twoFactor.updateMany({
      where: { userId, enabledAt: null, keyId: row.keyId, secret: { equals: row.secret }, OR: [{ lastStep: null }, { lastStep: { lt: step } }] },
      data: { lastStep: step, enabledAt: at },
    });
    if (count !== 1) throw invalidCode();
    await tx.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    await tx.twoFactorRecoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: recoveryHash(c) })) });
    await tx.session.deleteMany({ where: { userId, ...(sessionId ? { id: { not: sessionId } } : {}) } });
    if (sessionId) await tx.session.updateMany({ where: { id: sessionId, userId }, data: { twoFactorAt: at } });
  });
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
