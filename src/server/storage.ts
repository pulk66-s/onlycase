import { randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { AppError } from "./errors";

/**
 * Private image storage: a folder outside `public/` (STORAGE_DIR, `./storage` by default), never served as is.
 * Images only leave through routes that check access. TODO: replace with private object storage + signed URLs.
 */
const root = () => path.resolve(process.env.STORAGE_DIR ?? "storage");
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

async function makeThumb(original: Buffer) {
  return sharp(original, LIMIT).resize({ ...THUMB, fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer();
}

/**
 * Checks the upload and stores it. Photos accept JPEG/PNG/WebP/GIF images and MP4/WebM videos; covers are still images only.
 * Images are re-encoded as WebP (which strips EXIF/GPS metadata); animated GIFs/WebPs stay animated; videos are stored as is.
 */
export async function saveImage(input: Buffer, kind: "photo" | "cover"): Promise<string> {
  const video = kind === "photo" ? videoExt(input) : null;
  if (input.length === 0 || input.length > (video ? MAX_VIDEO_BYTES : MAX_UPLOAD_BYTES)) {
    throw new AppError("INVALID_IMAGE", video ? "Video is empty or too large (50 MB maximum)." : "Image is empty or too large (12 MB maximum).");
  }
  let out: Buffer;
  let ext = "webp";
  if (video) {
    out = input;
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
  await mkdir(path.join(root(), `${kind}s`), { recursive: true });
  await writeFile(path.join(root(), key), out, { mode: 0o600 });
  // Miniature pour les grilles (quelques dizaines de Ko au lieu de la photo complète). Static first frame for animations; none for videos.
  if (kind === "photo" && !video) await writeFile(path.join(root(), thumbKey(key)), await makeThumb(out), { mode: 0o600 });
  return key;
}

export async function readImage(key: string, size: "full" | "thumb" = "full"): Promise<Buffer> {
  if (!KEY_RE.test(key)) throw new AppError("NOT_FOUND");
  try {
    if (size === "thumb" && key.endsWith(".webp")) {
      try {
        return await readFile(path.join(root(), thumbKey(key)));
      } catch {
        // Photo envoyée avant l'existence des miniatures : on la génère une fois et on la garde.
        const thumb = await makeThumb(await readFile(path.join(root(), key)));
        await writeFile(path.join(root(), thumbKey(key)), thumb, { mode: 0o600 }).catch(() => {});
        return thumb;
      }
    }
    return await readFile(path.join(root(), key));
  } catch {
    throw new AppError("NOT_FOUND");
  }
}

export async function deleteImage(key: string | null | undefined) {
  if (key && KEY_RE.test(key)) {
    await unlink(path.join(root(), key)).catch(() => {});
    await unlink(path.join(root(), thumbKey(key))).catch(() => {});
  }
}
