import { randomBytes } from "node:crypto";
import { open, readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db";
import { stripVideoMetadata } from "./video-metadata";

/**
 * One-off cleanup of the videos stored before uploads were stripped of their metadata (`npm run media:strip-video-metadata`).
 * Walks the Photo rows whose storageKey is a video and the video files of STORAGE_DIR/photos (orphans included), and rewrites
 * each file that still carries metadata. Idempotent: an already clean file comes out of the stripper unchanged and is skipped.
 * A file is replaced atomically (temp file in the same folder, fsync, rename, same mode) and never deleted: if anything fails,
 * the original stays as it is and the temp file is removed.
 */
export type BackfillSummary = { scanned: number; cleaned: number; alreadyClean: number; failed: number; missing: number };
export type BackfillOptions = { dryRun?: boolean; limit?: number; log?: (line: string) => void };

const VIDEO_KEY = /^photos\/[0-9a-f]{32}\.(mp4|webm)$/;

export async function backfillVideoMetadata({ dryRun = false, limit, log = console.log }: BackfillOptions = {}): Promise<BackfillSummary> {
  const root = path.resolve(process.env.STORAGE_DIR ?? "storage");
  const rows = await prisma.photo.findMany({ where: { OR: [{ storageKey: { endsWith: ".mp4" } }, { storageKey: { endsWith: ".webm" } }] }, select: { storageKey: true } });
  const files = await readdir(path.join(root, "photos")).catch(() => [] as string[]);
  const keys = [...new Set([...rows.map((r) => r.storageKey), ...files.map((f) => `photos/${f}`)])].filter((k) => VIDEO_KEY.test(k)).sort();

  const summary: BackfillSummary = { scanned: 0, cleaned: 0, alreadyClean: 0, failed: 0, missing: 0 };
  for (const key of keys) {
    if (limit !== undefined && summary.scanned >= limit) break;
    summary.scanned++;
    const file = path.join(root, key);
    let input: Buffer;
    try {
      input = await readFile(file);
    } catch {
      summary.missing++;
      log(`missing  ${key} (in the database, not on disk)`);
      continue;
    }
    let output: Buffer;
    let changed: boolean;
    try {
      ({ output, changed } = stripVideoMetadata(input));
    } catch (e) {
      summary.failed++;
      log(`failed   ${key}: ${(e as Error).message} (left as is)`);
      continue;
    }
    if (!changed) {
      summary.alreadyClean++;
      continue;
    }
    if (dryRun) {
      summary.cleaned++;
      log(`would clean ${key}`);
      continue;
    }
    try {
      await replaceAtomically(file, output);
      summary.cleaned++;
      log(`cleaned  ${key}`);
    } catch (e) {
      summary.failed++;
      log(`failed   ${key}: ${(e as Error).message} (left as is)`);
    }
  }
  log(`${dryRun ? "[dry run] " : ""}scanned ${summary.scanned}, ${dryRun ? "to clean" : "cleaned"} ${summary.cleaned}, already clean ${summary.alreadyClean}, failed ${summary.failed}, missing ${summary.missing}`);
  return summary;
}

/** Writes `bytes` next to `file`, fsyncs it, renames it over `file` (keeping its mode) and fsyncs the folder. */
async function replaceAtomically(file: string, bytes: Buffer) {
  const mode = (await stat(file)).mode & 0o777;
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const fh = await open(tmp, "wx", mode);
    try {
      await fh.writeFile(bytes);
      await fh.chmod(mode); // the umask may have narrowed it
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
  const dir = await open(path.dirname(file), "r");
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}
