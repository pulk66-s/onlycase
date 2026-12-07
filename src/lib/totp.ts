import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * TOTP (RFC 6238 over HOTP, RFC 4226) as authenticator apps expect it: HMAC-SHA-1, 6 digits, 30-second steps, a 160-bit
 * secret shown in base32 (RFC 4648, no padding). Recovery codes: 10 random characters, single use, stored as SHA-256.
 * The Rust twin is rust/crates/identity/src/totp.rs (same vectors, same formats).
 */

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_S = 30;
export const SECRET_BYTES = 20;
export const RECOVERY_CODES = 10;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** Recovery code characters: no 0/o, 1/l/i, so a code copied by hand is not misread. */
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export function base32Encode(bytes: Uint8Array): string {
  let out = "", bits = 0, value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Base32 (case, spaces and padding ignored), or null when a character is not base32. */
export function base32Decode(s: string): Buffer | null {
  const clean = s.replace(/[\s=]/g, "").toUpperCase();
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const c of clean) {
    const i = BASE32.indexOf(c);
    if (i < 0) return null;
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** HOTP (RFC 4226) of `counter`, `digits` long, with HMAC-`algorithm` (sha1 for the apps; sha256/sha512 for the RFC 6238 vectors). */
export function hotp(secret: Uint8Array, counter: bigint, digits = TOTP_DIGITS, algorithm: "sha1" | "sha256" | "sha512" = "sha1"): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter);
  const mac = createHmac(algorithm, secret).update(msg).digest();
  const offset = mac[mac.length - 1] & 15;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

/** The 30-second time step of a moment (ms since the epoch). */
export const timeStep = (ms: number) => BigInt(Math.floor(ms / 1000 / TOTP_PERIOD_S));

/** TOTP (RFC 6238) at a moment. */
export const totp = (secret: Uint8Array, ms: number, digits = TOTP_DIGITS, algorithm: "sha1" | "sha256" | "sha512" = "sha1") =>
  hotp(secret, timeStep(ms), digits, algorithm);

/**
 * The time step a 6-digit code belongs to, among the current one and its two neighbours (±30 s of clock drift), or null.
 * Every candidate is computed and compared in constant time. The caller refuses a step already used (no replay).
 */
export function matchStep(secret: Uint8Array, code: string, ms: number): bigint | null {
  if (!/^\d{6}$/.test(code)) return null;
  const now = timeStep(ms);
  let found: bigint | null = null;
  for (const step of [now - BigInt(1), now, now + BigInt(1)]) {
    if (timingSafeEqual(Buffer.from(hotp(secret, step)), Buffer.from(code)) && found === null) found = step;
  }
  return found;
}

export const newSecret = () => randomBytes(SECRET_BYTES);

/** The otpauth:// URI an authenticator app reads (QR code or link): label « OnlyCase:<account> », issuer OnlyCase. */
export function otpauthUri(secret: Uint8Array, account: string, issuer = "OnlyCase") {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${base32Encode(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_S}`;
}

/** A code as typed: digits only for a TOTP code; lower case without spaces or dashes for a recovery code. */
export const normalizeCode = (raw: string) => raw.replace(/[\s-]/g, "").toLowerCase();
export const isTotpCode = (normalized: string) => /^\d{6}$/.test(normalized);
export const isRecoveryCode = (normalized: string) => new RegExp(`^[${RECOVERY_ALPHABET}]{10}$`).test(normalized);

/** One recovery code, shown as « xxxxx-xxxxx ». */
export function newRecoveryCode(): string {
  let s = "";
  // 256 is not a multiple of 31: values past the last full block are drawn again (no bias).
  while (s.length < 10) for (const b of randomBytes(16)) if (b < 248 && s.length < 10) s += RECOVERY_ALPHABET[b % 31];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

/** What is stored for a recovery code: SHA-256 of its normalized form (the codes are random, 50 bits: no salt needed). */
export const recoveryHash = (code: string) => createHash("sha256").update(`onlycase-2fa-recovery-v1:${normalizeCode(code)}`).digest("hex");
