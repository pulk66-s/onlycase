import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Short-lived, account-bound signatures of media URLs (flag `privateMedia`, see src/server/media-url.ts).
 *
 * A signed URL carries `?exp=<unix seconds>&sig=<base64url HMAC-SHA256(kind|id|size|userId|exp)>`. The HMAC key is not the
 * master secret itself but a key derived from it with a labelled HMAC ([`deriveMediaKey`]), so it can never be confused with
 * the draw seeds made from the same secret. The Rust twin (rust/crates/platform/src/media_url.rs) signs byte for byte alike.
 *
 * `exp` is rounded up to hour buckets: every URL signed during the same hour carries the same `exp`, so a page reloaded within
 * the hour asks for the same URLs and the browser cache still answers. A URL is valid from 1 h (signed at the end of a bucket)
 * to 2 h (signed at its start).
 */
export const MEDIA_URL_BUCKET_S = 3600;
const KEY_LABEL = "onlycase-media-url-v1";

export type MediaKind = "photo";
export type MediaSize = "full" | "thumb";

/** Dedicated key of the media URLs: HMAC-SHA256(master secret, label). */
export const deriveMediaKey = (masterSecret: string) => createHmac("sha256", masterSecret).update(KEY_LABEL).digest();

/** Expiry (unix seconds) of a URL signed at `nowMs`: the end of the next hour bucket, so between 1 and 2 hours away. */
export const mediaUrlExpiry = (nowMs: number) => (Math.floor(nowMs / 1000 / MEDIA_URL_BUCKET_S) + 2) * MEDIA_URL_BUCKET_S;

export const mediaSignature = (key: Buffer, kind: MediaKind, id: string, size: MediaSize, userId: string, exp: number) =>
  createHmac("sha256", key).update(`${kind}|${id}|${size}|${userId}|${exp}`).digest("base64url");

/**
 * Is `sig` the signature of this media for this account, and is `exp` still ahead? An expiry further away than any URL this
 * server hands out (two buckets) is refused too. The signatures are compared in constant time.
 */
export function verifyMediaSignature(
  key: Buffer, kind: MediaKind, id: string, size: MediaSize, userId: string, exp: string | null, sig: string | null, nowMs: number,
): boolean {
  if (!exp || !sig || !/^[1-9]\d{0,11}$/.test(exp)) return false;
  const e = Number(exp);
  const now = Math.floor(nowMs / 1000);
  if (e <= now || e > now + 2 * MEDIA_URL_BUCKET_S) return false;
  const expected = Buffer.from(mediaSignature(key, kind, id, size, userId, e));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Seconds a signed response may stay in the browser cache: what is left of the URL's validity, one hour at most. */
export const signedMaxAge = (exp: number, nowMs: number) => Math.max(0, Math.min(exp - Math.floor(nowMs / 1000), MEDIA_URL_BUCKET_S));
