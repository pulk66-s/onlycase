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
const KEY_RE = /^(photos|covers)\/[0-9a-f]{32}\.webp$/;
const LIMIT = { limitInputPixels: 50_000_000, failOn: "error" as const };

export const isStoredKey = (key: string) => KEY_RE.test(key);
const thumbKey = (key: string) => key.replace(/\.webp$/, ".t.webp");
const THUMB = { width: 420, height: 560 };

async function makeThumb(original: Buffer) {
  return sharp(original, LIMIT).resize({ ...THUMB, fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer();
}

/** Checks that the file is a JPEG/PNG/WebP image, re-encodes it as WebP (which strips EXIF/GPS metadata) and stores it. */
export async function saveImage(input: Buffer, kind: "photo" | "cover"): Promise<string> {
  if (input.length === 0 || input.length > MAX_UPLOAD_BYTES) throw new AppError("INVALID_IMAGE", "Image is empty or too large (12 MB maximum).");
  let out: Buffer;
  try {
    const meta = await sharp(input, LIMIT).metadata();
    if (!meta.format || !["jpeg", "png", "webp"].includes(meta.format)) throw new Error("format");
    const box = kind === "cover" ? { width: 1400, height: 1400 } : { width: 1600, height: 2400 };
    out = await sharp(input, LIMIT).rotate().resize({ ...box, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  } catch {
    throw new AppError("INVALID_IMAGE", "Unreadable file: upload a JPEG, PNG or WebP image.");
  }
  const key = `${kind}s/${randomBytes(16).toString("hex")}.webp`;
  await mkdir(path.join(root(), `${kind}s`), { recursive: true });
  await writeFile(path.join(root(), key), out, { mode: 0o600 });
  // Miniature pour les grilles (quelques dizaines de Ko au lieu de la photo complète).
  if (kind === "photo") await writeFile(path.join(root(), thumbKey(key)), await makeThumb(out), { mode: 0o600 });
  return key;
}

export async function readImage(key: string, size: "full" | "thumb" = "full"): Promise<Buffer> {
  if (!KEY_RE.test(key)) throw new AppError("NOT_FOUND");
  try {
    if (size === "thumb") {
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
