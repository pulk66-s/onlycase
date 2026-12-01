import { lstat, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { replaceAtomically } from "./atomic-replace";

/**
 * Metadata of the still images kept in STORAGE_DIR/_demo-cache (art downloaded for the demo data: picsum, Wikimedia
 * Commons…). Downloads used to be cached as is, EXIF and GPS included; `download` now strips them before caching, and
 * `npm run media:strip-demo-exif` cleans the files cached before that.
 */
export type StillFormat = "jpeg" | "png" | "webp";

/** Sniffs the format from the first bytes (the cache files have no extension). */
export function stillFormat(b: Buffer): StillFormat | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(PNG_SIGNATURE)) return "png";
  if (b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG chunks that carry EXIF, text (XMP, comments, authors…) or a timestamp. */
const PNG_META = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

/**
 * Whether the file still carries metadata: EXIF (orientation, camera, GPS…), XMP, IPTC, comments. A colour profile alone
 * doesn't count. Walks the container structure, so it is exact and cheap; an unparsable structure counts as dirty.
 */
export function hasImageMetadata(b: Buffer, format: StillFormat): boolean {
  try {
    if (format === "jpeg") {
      let i = 2;
      while (i + 4 <= b.length) {
        if (b[i] !== 0xff) return true;
        const marker = b[i + 1];
        if (marker === 0xff) { i++; continue; } // fill byte
        if (marker === 0xd9 || marker === 0xda) return false; // end of image / start of scan: no more headers
        if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
        const len = b.readUInt16BE(i + 2);
        if (len < 2) return true;
        const sig = b.toString("latin1", i + 4, Math.min(i + 4 + 12, b.length));
        if (marker === 0xfe) return true; // COM
        if (marker >= 0xe1 && marker <= 0xef) {
          // APP1 (Exif, XMP), APP13 (IPTC)… Only a colour profile (APP2 ICC_PROFILE) and Adobe's colour flag (APP14) are kept.
          const benign = (marker === 0xe2 && sig.startsWith("ICC_PROFILE")) || (marker === 0xee && sig.startsWith("Adobe"));
          if (!benign) return true;
        }
        i += 2 + len;
      }
      return true;
    }
    if (format === "png") {
      let i = 8;
      while (i + 8 <= b.length) {
        const len = b.readUInt32BE(i);
        const type = b.toString("latin1", i + 4, i + 8);
        if (PNG_META.has(type)) return true;
        if (type === "IEND") return false;
        i += 12 + len;
      }
      return true;
    }
    let i = 12;
    while (i + 8 <= b.length) {
      const type = b.toString("latin1", i, i + 4);
      if (type === "EXIF" || type === "XMP ") return true;
      const len = b.readUInt32LE(i + 4);
      i += 8 + len + (len % 2);
    }
    return false;
  } catch {
    return true;
  }
}

const LIMIT = { limitInputPixels: 50_000_000, failOn: "error" as const };

/**
 * Re-encodes a JPEG/PNG/WebP that carries metadata, in the same format: orientation applied (`.rotate()`), then every
 * piece of metadata dropped, as sharp does by default (like uploads in storage.ts). Anything else (GIF, video, JSON, an
 * already clean image) comes back unchanged. Throws if the image can't be decoded.
 */
export async function stripStillImage(input: Buffer): Promise<{ output: Buffer; changed: boolean }> {
  const format = stillFormat(input);
  if (!format || !hasImageMetadata(input, format)) return { output: input, changed: false };
  let output: Buffer;
  if (format === "jpeg") output = await sharp(input, LIMIT).rotate().jpeg({ quality: 90 }).toBuffer();
  else if (format === "png") output = await sharp(input, LIMIT).rotate().png().toBuffer();
  else {
    const animated = ((await sharp(input, LIMIT).metadata()).pages ?? 1) > 1;
    const img = sharp(input, { ...LIMIT, animated });
    output = await (animated ? img : img.rotate()).webp({ quality: 90 }).toBuffer();
  }
  return { output, changed: true };
}

export type DemoExifSummary = { scanned: number; cleaned: number; alreadyClean: number; failed: number; skipped: number };
export type DemoExifOptions = {
  dryRun?: boolean;
  limit?: number;
  log?: (line: string) => void;
  /** The uid the run acts as (tests); process.getuid() by default. */
  uid?: number;
};

export const demoCacheDir = () => path.resolve(process.env.STORAGE_DIR ?? "storage", "_demo-cache");

/**
 * One-off cleanup of STORAGE_DIR/_demo-cache (`npm run media:strip-demo-exif`): every JPEG/PNG/WebP that still carries
 * metadata is rewritten stripped. Other files (GIF, videos, API answers) are skipped. Idempotent: clean files are left
 * alone. A file is replaced atomically (temp file in the same folder, fsync, rename, folder fsync, same mode and owner)
 * and never deleted: if anything fails the original stays as it is. Files owned by another user are refused (root works:
 * the new file gets the original owner back).
 */
export async function backfillDemoExif({ dryRun = false, limit, log = console.log, uid = process.getuid?.() }: DemoExifOptions = {}): Promise<DemoExifSummary> {
  const dir = demoCacheDir();
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => !n.startsWith(".")).sort();
  const summary: DemoExifSummary = { scanned: 0, cleaned: 0, alreadyClean: 0, failed: 0, skipped: 0 };
  const failed = (name: string, why: string) => {
    summary.failed++;
    log(`failed   ${name}: ${why} (left as is)`);
  };
  for (const name of names) {
    if (limit !== undefined && summary.scanned >= limit) break;
    const file = path.join(dir, name);
    let before;
    let input: Buffer;
    try {
      before = await lstat(file);
      if (!before.isFile()) { summary.skipped++; continue; }
      input = await readFile(file);
    } catch (e) {
      failed(name, (e as Error).message);
      continue;
    }
    const format = stillFormat(input);
    if (!format) { summary.skipped++; continue; }
    summary.scanned++;
    if (!hasImageMetadata(input, format)) { summary.alreadyClean++; continue; }
    if (uid !== undefined && uid !== 0 && uid !== before.uid) {
      failed(name, `owned by uid ${before.uid}, run this as that user`);
      continue;
    }
    let output: Buffer;
    try {
      ({ output } = await stripStillImage(input));
    } catch (e) {
      failed(name, (e as Error).message);
      continue;
    }
    if (dryRun) {
      summary.cleaned++;
      log(`would clean ${name}`);
      continue;
    }
    try {
      const replaced = await replaceAtomically(file, output, before, uid === 0, async () => {
        const now = await stat(file).catch(() => null);
        if (!now) return "it was deleted meanwhile";
        if (now.ino !== before.ino || now.size !== before.size || now.mtimeMs !== before.mtimeMs) return "it changed meanwhile";
        return null;
      });
      summary.cleaned++;
      log(`cleaned  ${name}${replaced.dirSynced ? "" : " (warning: the folder could not be fsynced)"}`);
    } catch (e) {
      failed(name, (e as Error).message);
    }
  }
  log(`${dryRun ? "[dry run] " : ""}scanned ${summary.scanned}, ${dryRun ? "to clean" : "cleaned"} ${summary.cleaned}, already clean ${summary.alreadyClean}, failed ${summary.failed} (other files skipped: ${summary.skipped})`);
  return summary;
}
