import { deriveMediaKey, mediaSignature, mediaUrlExpiry, signedMaxAge, verifyMediaSignature, type MediaSize } from "@/lib/media-signature";
import type { Tx } from "./db";
import { AppError } from "./errors";
import { getFlags } from "./flags";
import { masterKey } from "./seeds";

/**
 * The one place media URLs are built.
 *
 * Photos and videos (`/api/photos/:id/image[?size=thumb]`): while the `privateMedia` flag is on, their URLs are signed for the
 * member they are handed to and expire within 1 to 2 hours (src/lib/media-signature.ts); the route then requires that signature
 * on top of the session and ownership checks. Flag off, the URLs are plain, as before. Previews (already blurred, shown to every
 * member on a case page) and collection covers are public by nature behind the login: their URLs stay unsigned.
 *
 * Mirrored in rust/crates/platform/src/media_url.rs.
 */
export { MEDIA_URL_BUCKET_S, type MediaSize } from "@/lib/media-signature";

let derived: { from: string; key: Buffer } | null = null;
/** Key of the signatures, derived from SEED_MASTER_KEY (labelled HMAC: never the master key itself). */
function mediaKey(): Buffer {
  const master = masterKey();
  if (derived?.from !== master) derived = { from: master, key: deriveMediaKey(master) };
  return derived.key;
}

const photoPath = (id: string, size: MediaSize) => `/api/photos/${id}/image${size === "thumb" ? "?size=thumb" : ""}`;

/** Signed URL of a photo (or video) for this member: `…/image[?size=thumb]&exp=…&sig=…`. */
export function signedMediaUrl(id: string, size: MediaSize, userId: string, nowMs = Date.now()) {
  const exp = mediaUrlExpiry(nowMs);
  return `${photoPath(id, size)}${size === "thumb" ? "&" : "?"}exp=${exp}&sig=${mediaSignature(mediaKey(), "photo", id, size, userId, exp)}`;
}

export type MediaUrls = { photo: (id: string, size?: MediaSize) => string };

/**
 * URL builder for the member a response is for: signed when `privateMedia` is on, plain otherwise.
 * `db`: the transaction to read the flag through, when called inside one.
 */
export async function mediaUrls(userId: string, db?: Pick<Tx, "featureFlag">): Promise<MediaUrls> {
  const signed = (await getFlags(db)).privateMedia;
  const now = Date.now();
  return { photo: (id, size = "full") => (signed ? signedMediaUrl(id, size, userId, now) : photoPath(id, size)) };
}

/** Blurred teaser of a preview photo: open to every member while the collection is on sale, never signed. */
export const photoPreviewUrl = (id: string) => `/api/photos/${id}/preview`;
/** Cover of a collection: shown to every member, never signed. */
export const seriesCoverUrl = (slug: string) => `/api/series/${slug}/cover`;

/** Cache of a photo while the flag is off: a photo never changes, so the private browser cache keeps it. */
const LEGACY_CACHE = "private, max-age=86400, immutable";

/**
 * PRIVATE_MEDIA_GRACE_UNTIL (RFC 3339 date-time, e.g. `2026-12-01T12:00:00Z`): until then, an unsigned photo URL is still served
 * while the flag is on (pages loaded before the switch keep their images). Unset or unreadable: no grace.
 */
export function mediaGraceUntil(): number | null {
  const raw = process.env.PRIVATE_MEDIA_GRACE_UNTIL?.trim();
  if (!raw) return null;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : at;
}

/**
 * Signature check of the photo route, run after the session check and before the ownership check (so a refusal here says
 * nothing about the photo). Returns the Cache-Control of the answer.
 * - flag off: the URL's `exp`/`sig`, if any, are ignored and the photo is cached as before;
 * - flag on: a valid signature for this member is required (403 otherwise: expired, tampered, made for another account, or
 *   missing once the grace period is over). An unsigned URL during the grace period is served but not cached.
 */
export async function checkMediaSignature(url: URL, id: string, size: MediaSize, userId: string, nowMs = Date.now()): Promise<string> {
  if (!(await getFlags()).privateMedia) return LEGACY_CACHE;
  const exp = url.searchParams.get("exp");
  const sig = url.searchParams.get("sig");
  if (exp === null && sig === null) {
    const grace = mediaGraceUntil();
    if (grace !== null && nowMs < grace) return "private, no-store";
  } else if (verifyMediaSignature(mediaKey(), "photo", id, size, userId, exp, sig, nowMs)) {
    return `private, max-age=${signedMaxAge(Number(exp), nowMs)}`;
  }
  throw new AppError("FORBIDDEN", "This media link has expired. Reload the page.");
}
