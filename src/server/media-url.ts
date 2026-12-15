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
/** Image of a drop (flag `caseCovers`): its own image, or the cover of its collection when it has none. Never signed. */
export const caseCoverUrl = (slug: string) => `/api/cases/${slug}/cover`;

/**
 * The image shown for a drop: its own one while `caseCovers` is on and it has one, else its collection's cover, else null.
 * `on`: the flag, read once per response by the caller.
 */
export const dropCoverUrl = (c: { slug: string; coverKey: string | null }, s: { slug: string; coverKey: string | null }, on: boolean) =>
  on && c.coverKey ? caseCoverUrl(c.slug) : s.coverKey ? seriesCoverUrl(s.slug) : null;

/** Cache of a photo while the flag is off: a photo never changes, so the private browser cache keeps it. */
const LEGACY_CACHE = "private, max-age=86400, immutable";

/** Strict RFC 3339 date-time with a time zone (`2026-12-01T12:00:00Z`, `…+01:00`): what the Rust twin accepts too. */
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;
/** A grace period ending further than this is accepted, but warned about at start-up: it keeps unsigned URLs working. */
export const MAX_GRACE_MS = 7 * 86_400_000;

/** The grace date, or null when unset; "invalid" when set but not a strict RFC 3339 date-time. */
function parseGrace(raw: string | undefined): number | null | "invalid" {
  const s = raw?.trim();
  if (!s) return null;
  const at = RFC3339.test(s) ? Date.parse(s) : NaN;
  return Number.isNaN(at) ? "invalid" : at;
}

/**
 * PRIVATE_MEDIA_GRACE_UNTIL (strict RFC 3339 date-time, e.g. `2026-12-01T12:00:00Z`): until then, an unsigned photo URL is still
 * served while the flag is on (pages loaded before the switch keep their images). Unset or invalid: no grace.
 */
export function mediaGraceUntil(): number | null {
  const at = parseGrace(process.env.PRIVATE_MEDIA_GRACE_UNTIL);
  return at === "invalid" ? null : at;
}

/** Start-up check (instrumentation.ts): the warning to log about PRIVATE_MEDIA_GRACE_UNTIL, if any. */
export function mediaGraceWarning(nowMs = Date.now()): string | null {
  const raw = process.env.PRIVATE_MEDIA_GRACE_UNTIL;
  const at = parseGrace(raw);
  if (at === "invalid") return `PRIVATE_MEDIA_GRACE_UNTIL="${raw}" is not an RFC 3339 date-time (e.g. 2026-12-01T12:00:00Z): ignored, no grace period.`;
  if (at !== null && at - nowMs > MAX_GRACE_MS) return `PRIVATE_MEDIA_GRACE_UNTIL is more than 7 days away (${raw}): unsigned photo URLs keep working until then while privateMedia is on.`;
  return null;
}

/**
 * A fresh URL of a photo for this member (`GET /api/photos/:id/url`): what a page shows again when one of its signed URLs has
 * expired. Reads nothing in the database (no existence oracle): the URL itself is checked when it is used.
 */
export async function freshMediaUrl(id: string, size: MediaSize, userId: string) {
  return (await mediaUrls(userId)).photo(id, size);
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
