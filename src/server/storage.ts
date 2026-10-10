import { randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { AppError } from "./errors";

/**
 * Stockage privé des images : un dossier hors de `public/` (STORAGE_DIR, `./storage` par défaut), jamais servi tel quel.
 * Les images ne sortent que par des routes qui contrôlent l'accès. TODO: remplacer par un stockage objet privé + URLs signées.
 */
const root = () => path.resolve(process.env.STORAGE_DIR ?? "storage");
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const KEY_RE = /^(photos|covers)\/[0-9a-f]{32}\.webp$/;
const LIMIT = { limitInputPixels: 50_000_000, failOn: "error" as const };

export const isStoredKey = (key: string) => KEY_RE.test(key);

/** Vérifie que le fichier est bien une image JPEG/PNG/WebP, la réencode en WebP (ce qui supprime les métadonnées EXIF/GPS) et la stocke. */
export async function saveImage(input: Buffer, kind: "photo" | "cover"): Promise<string> {
  if (input.length === 0 || input.length > MAX_UPLOAD_BYTES) throw new AppError("INVALID_IMAGE", "Image vide ou trop lourde (12 Mo maximum).");
  let out: Buffer;
  try {
    const meta = await sharp(input, LIMIT).metadata();
    if (!meta.format || !["jpeg", "png", "webp"].includes(meta.format)) throw new Error("format");
    const box = kind === "cover" ? { width: 1400, height: 1400 } : { width: 1600, height: 2400 };
    out = await sharp(input, LIMIT).rotate().resize({ ...box, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  } catch {
    throw new AppError("INVALID_IMAGE", "Fichier illisible : envoie une image JPEG, PNG ou WebP.");
  }
  const key = `${kind}s/${randomBytes(16).toString("hex")}.webp`;
  await mkdir(path.join(root(), `${kind}s`), { recursive: true });
  await writeFile(path.join(root(), key), out, { mode: 0o600 });
  return key;
}

export async function readImage(key: string): Promise<Buffer> {
  if (!KEY_RE.test(key)) throw new AppError("NOT_FOUND");
  try {
    return await readFile(path.join(root(), key));
  } catch {
    throw new AppError("NOT_FOUND");
  }
}

export async function deleteImage(key: string | null | undefined) {
  if (key && KEY_RE.test(key)) await unlink(path.join(root(), key)).catch(() => {});
}
