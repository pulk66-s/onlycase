import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { AppError } from "./errors";
import { stripVideoMetadataIsolated } from "./video-metadata";

/**
 * Private image storage: a folder outside `public/` (STORAGE_DIR, `./storage` by default), never served as is.
 * Images only leave through routes that check access. TODO: replace with private object storage + signed URLs.
 */
const root = () => path.resolve(/* turbopackIgnore: true */ process.env.STORAGE_DIR ?? "storage");
/**
 * STORAGE_DIR/<key>: every file access below goes through here. The hints keep Turbopack's file tracer out of it: the folder
 * is only known at run time and lives outside the release, so there is nothing to bundle; without them the tracer can't
 * scope the path and copies the whole repository (src/, rust/, docs/…) into .next/standalone.
 */
const fileOf = (key: string) => path.join(/* turbopackIgnore: true */ root(), key);
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const KEY_RE = /^(photos|covers)\/[0-9a-f]{32}\.(webp|mp4|webm)$/;
const LIMIT = { limitInputPixels: 50_000_000, failOn: "error" as const };

export const isStoredKey = (key: string) => KEY_RE.test(key);
const thumbKey = (key: string) => key.replace(/\.webp$/, ".t.webp");

export const contentTypeOf = (key: string) => (key.endsWith(".mp4") ? "video/mp4" : key.endsWith(".webm") ? "video/webm" : "image/webp");

/** Sniffs the container from its first bytes (never trusts the file name or the declared type). */
function videoExt(b: Buffer): "mp4" | "webm" | null {
  if (b.length > 12 && b.toString("latin1", 4, 8) === "ftyp") return "mp4";
  if (b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "webm";
  return null;
}
const THUMB = { width: 420, height: 560 };
const previewKey = (key: string) => key.replace(/\.webp$/, ".p.webp");
const PREVIEW = { width: 360, height: 480, sharpUntil: 0.4, blurredFrom: 0.6, blur: 24 };

/**
 * Teaser version of a photo, built here so the original never leaves the server: small, lossy, with the top half readable and the
 * bottom half blurred hard enough that nothing can be recovered from it (blur is applied BEFORE the file is encoded).
 */
async function makePreview(original: Buffer) {
  const base = sharp(original, LIMIT).rotate().resize({ width: PREVIEW.width, height: PREVIEW.height, fit: "inside", withoutEnlargement: true }).removeAlpha();
  const { data: crisp, info } = await base.clone().raw().toBuffer({ resolveWithObject: true });
  const { data: soft } = await sharp(crisp, { raw: info }).blur(PREVIEW.blur).raw().toBuffer({ resolveWithObject: true });
  // Per-row mix: crisp down to `sharpUntil`, blurred from `blurredFrom`, linear in between. Done before encoding, so the file holds no more than it shows.
  const out = Buffer.allocUnsafe(crisp.length);
  const rowBytes = info.width * info.channels;
  for (let y = 0; y < info.height; y++) {
    const t = (y / info.height - PREVIEW.sharpUntil) / (PREVIEW.blurredFrom - PREVIEW.sharpUntil);
    const k = Math.min(1, Math.max(0, t));
    for (let i = y * rowBytes; i < (y + 1) * rowBytes; i++) out[i] = Math.round(crisp[i] * (1 - k) + soft[i] * k);
  }
  return sharp(out, { raw: info }).webp({ quality: 55 }).toBuffer();
}

async function makeThumb(original: Buffer) {
  return sharp(original, LIMIT).resize({ ...THUMB, fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer();
}

/**
 * Checks the upload and stores it. Photos accept JPEG/PNG/WebP/GIF images and MP4/WebM videos; covers are still images only.
 * Images are re-encoded as WebP (which strips EXIF/GPS metadata); animated GIFs/WebPs stay animated; videos are remuxed
 * without re-encoding, minus their metadata (GPS, device, dates, encoder, titles, non-audio/video tracks: video-metadata.ts),
 * and a video that can't be fully parsed is refused, never stored as is. The parsing runs in a worker thread (heap cap,
 * 10 s timeout), never on the event loop.
 */
export async function saveImage(input: Buffer, kind: "photo" | "cover"): Promise<string> {
  const video = kind === "photo" ? videoExt(input) : null;
  if (input.length === 0 || input.length > (video ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES)) {
    throw new AppError("INVALID_IMAGE", video ? "Video is empty or too large (50 MB maximum)." : "Image is empty or too large (12 MB maximum).");
  }
  let out: Buffer;
  let ext = "webp";
  if (video) {
    try {
      out = (await stripVideoMetadataIsolated(input)).output;
    } catch {
      throw new AppError("INVALID_IMAGE", "Unreadable or damaged video: upload a valid MP4 or WebM file.");
    }
    ext = video;
  } else {
    try {
      const meta = await sharp(input, LIMIT).metadata();
      if (!meta.format || !["jpeg", "png", "webp", "gif"].includes(meta.format)) throw new Error("format");
      const box = kind === "cover" ? { width: 1400, height: 1400 } : { width: 1600, height: 2400 };
      const animated = kind === "photo" && (meta.pages ?? 1) > 1;
      const img = sharp(input, { ...LIMIT, animated });
      out = await (animated ? img : img.rotate()).resize({ ...box, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    } catch {
      throw new AppError("INVALID_IMAGE", "Unreadable file: upload a JPEG, PNG, WebP or GIF image, or an MP4/WebM video.");
    }
  }
  const key = `${kind}s/${randomBytes(16).toString("hex")}.${ext}`;
  await mkdir(fileOf(`${kind}s`), { recursive: true });
  await writeFile(fileOf(key), out, { mode: 0o600 });
  // Miniature pour les grilles (quelques dizaines de Ko au lieu de la photo complète). Static first frame for animations; none for videos.
  if (kind === "photo" && !video) {
    try {
      await writeFile(fileOf(thumbKey(key)), await makeThumb(out), { mode: 0o600 });
    } catch (e) {
      // No orphan original (nor a partial thumbnail): nothing points at this key yet.
      await deleteImage(key);
      throw e;
    }
  }
  return key;
}

export async function readImage(key: string, size: "full" | "thumb" | "preview" = "full"): Promise<Buffer> {
  if (!KEY_RE.test(key)) throw new AppError("NOT_FOUND");
  try {
    if (size === "preview") {
      try {
        return await readFile(fileOf(previewKey(key)));
      } catch {
        const preview = await makePreview(await readFile(fileOf(key)));
        await writeFile(fileOf(previewKey(key)), preview, { mode: 0o600 }).catch(() => {});
        return preview;
      }
    }
    if (size === "thumb" && key.endsWith(".webp")) {
      try {
        return await readFile(fileOf(thumbKey(key)));
      } catch {
        // Photo uploaded before thumbnails existed: generate it once and keep it.
        const thumb = await makeThumb(await readFile(fileOf(key)));
        await writeFile(fileOf(thumbKey(key)), thumb, { mode: 0o600 }).catch(() => {});
        return thumb;
      }
    }
    return await readFile(fileOf(key));
  } catch {
    throw new AppError("NOT_FOUND");
  }
}

/** Size in bytes of a stored original (photo or video). */
export async function storedSize(key: string): Promise<number> {
  if (!KEY_RE.test(key)) throw new AppError("NOT_FOUND");
  try {
    return (await stat(fileOf(key))).size;
  } catch {
    throw new AppError("NOT_FOUND");
  }
}

/** Bytes `start`..`end` (inclusive) of a stored original: a video seek reads only that slice, never the whole file. */
export async function readImageRange(key: string, start: number, end: number): Promise<Buffer> {
  if (!KEY_RE.test(key)) throw new AppError("NOT_FOUND");
  let fh;
  try {
    fh = await open(fileOf(key), "r");
    const buf = Buffer.alloc(end - start + 1);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    return buf.subarray(0, bytesRead);
  } catch {
    throw new AppError("NOT_FOUND");
  } finally {
    await fh?.close();
  }
}

/* ---------- Feature request attachments ---------- */

/** Their own key space, so a photo route can never be pointed at one (and the reverse). */
const ATTACHMENT_RE = /^attachments\/[0-9a-f]{32}\.(webp|zip)$/;
export const MAX_ZIP_BYTES = 50 * 1024 * 1024;
export const isAttachmentKey = (key: string) => ATTACHMENT_RE.test(key);
export const attachmentIsImage = (key: string) => key.endsWith(".webp");

/** PK\x03\x04 (local file header) or PK\x05\x06 (empty archive): the only zips accepted. */
const isZip = (b: Buffer) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6));

/**
 * Stores a file sent with a feature request: a zip is kept as is (never opened by the server), anything else must be a
 * JPEG/PNG/WebP/GIF image and is re-encoded as WebP, which strips its metadata and anything hidden in it.
 */
export async function saveAttachment(input: Buffer): Promise<{ key: string; size: number }> {
  let out: Buffer;
  let ext: "zip" | "webp";
  if (isZip(input)) {
    if (input.length > MAX_ZIP_BYTES) throw new AppError("INVALID_IMAGE", "Zip file too large (50 MB maximum).");
    out = input;
    ext = "zip";
  } else {
    if (input.length === 0 || input.length > MAX_UPLOAD_BYTES) throw new AppError("INVALID_IMAGE", "Image is empty or too large (12 MB maximum).");
    try {
      const meta = await sharp(input, LIMIT).metadata();
      if (!meta.format || !["jpeg", "png", "webp", "gif"].includes(meta.format)) throw new Error("format");
      const animated = (meta.pages ?? 1) > 1;
      const img = sharp(input, { ...LIMIT, animated });
      out = await (animated ? img : img.rotate()).resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    } catch {
      throw new AppError("INVALID_IMAGE", "Unsupported file: attach JPEG, PNG, WebP or GIF images, or a zip archive.");
    }
    ext = "webp";
  }
  const key = `attachments/${randomBytes(16).toString("hex")}.${ext}`;
  await mkdir(fileOf("attachments"), { recursive: true });
  await writeFile(fileOf(key), out, { mode: 0o600 });
  return { key, size: out.length };
}

export async function readAttachment(key: string): Promise<Buffer> {
  if (!ATTACHMENT_RE.test(key)) throw new AppError("NOT_FOUND");
  try {
    return await readFile(fileOf(key));
  } catch {
    throw new AppError("NOT_FOUND");
  }
}

export async function deleteAttachment(key: string) {
  if (ATTACHMENT_RE.test(key)) await unlink(fileOf(key)).catch(() => {});
}

/* ---------- Requisition files (src/server/legal.ts) ---------- */

/** Their own key space, never reachable from a photo or feature-request route. */
const LEGAL_RE = /^legal\/[0-9a-f]{32}\.(pdf|jpg|png)$/;
export const MAX_LEGAL_FILE_BYTES = 20 * 1024 * 1024;
export const isLegalKey = (key: string) => LEGAL_RE.test(key);
export const legalContentType = (key: string) => (key.endsWith(".pdf") ? "application/pdf" : key.endsWith(".png") ? "image/png" : "image/jpeg");

/** Sniffed from the first bytes (never the name or the declared type): PDF, JPEG or PNG only. */
export function legalFileExt(b: Buffer): "pdf" | "jpg" | "png" | null {
  if (b.length >= 5 && b.toString("latin1", 0, 5) === "%PDF-") return "pdf";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  return null;
}

/**
 * Stores a file of a requisition (the order received, our answer…) byte for byte: it is evidence, so it is never re-encoded,
 * and it only ever leaves as a download (`Content-Disposition: attachment`, nosniff) to the super admin.
 */
export async function saveLegalFile(input: Buffer): Promise<{ key: string; size: number }> {
  if (input.length === 0 || input.length > MAX_LEGAL_FILE_BYTES) throw new AppError("INVALID_INPUT", "File is empty or too large (20 MB maximum).");
  const ext = legalFileExt(input);
  if (!ext) throw new AppError("INVALID_INPUT", "Unsupported file: attach a PDF, JPEG or PNG file.");
  const key = `legal/${randomBytes(16).toString("hex")}.${ext}`;
  await mkdir(path.join(root(), "legal"), { recursive: true, mode: 0o700 });
  await writeFile(path.join(root(), key), input, { mode: 0o600 });
  return { key, size: input.length };
}

export async function readLegalFile(key: string): Promise<Buffer> {
  if (!LEGAL_RE.test(key)) throw new AppError("NOT_FOUND");
  try {
    return await readFile(path.join(root(), key));
  } catch {
    throw new AppError("NOT_FOUND");
  }
}

export async function deleteLegalFile(key: string) {
  if (LEGAL_RE.test(key)) await unlink(path.join(root(), key)).catch(() => {});
}

export async function deleteImage(key: string | null | undefined) {
  if (key && KEY_RE.test(key)) {
    await unlink(fileOf(key)).catch(() => {});
    await unlink(fileOf(thumbKey(key))).catch(() => {});
    await unlink(fileOf(previewKey(key))).catch(() => {});
  }
}

/* ---------- Model releases (encrypted, see src/lib/release-crypto.ts) ---------- */

/** Their own key space under STORAGE_DIR/releases/: only ever ciphertext, written 0600, never served as a file. */
const RELEASE_RE = /^releases\/[0-9a-f]{32}\.bin$/;
export const isReleaseKey = (key: string) => RELEASE_RE.test(key);

/** Stores an already encrypted release (callers never hand plaintext to this function). */
export async function saveReleaseBlob(ciphertext: Buffer): Promise<string> {
  const key = `releases/${randomBytes(16).toString("hex")}.bin`;
  await mkdir(fileOf("releases"), { recursive: true, mode: 0o700 });
  await writeFile(fileOf(key), ciphertext, { mode: 0o600, flag: "wx" });
  return key;
}

export async function readReleaseBlob(key: string): Promise<Buffer> {
  if (!RELEASE_RE.test(key)) throw new AppError("NOT_FOUND");
  return readFile(fileOf(key));
}

export async function deleteReleaseBlob(key: string) {
  if (RELEASE_RE.test(key)) await unlink(fileOf(key)).catch(() => {});
}
