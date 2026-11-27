import { randomBytes } from "node:crypto";
import { open, readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { prisma } from "./db";
import { stripVideoMetadataIsolated } from "./video-metadata";

/**
 * One-off cleanup of the videos stored before uploads were stripped of their metadata (`npm run media:strip-video-metadata`).
 * Walks the Photo rows whose storageKey is a video and the video files of STORAGE_DIR/photos (orphans included), and rewrites
 * each file that still carries metadata. Idempotent: an already clean file comes out of the stripper unchanged and is skipped.
 *
 * Each file is parsed in the same isolated worker as uploads (heap cap, timeout), so a hostile stored file can't hang the run.
 * A file is replaced atomically (temp file in the same folder, fsync, rename, same mode and owner) and never deleted: if
 * anything fails, the original stays as it is and the temp file is removed. Right before the rename the file must still be
 * the one that was read and, for a key from the database, its Photo row must still exist: a video deleted meanwhile is not
 * brought back. Run it as the files' owner (root works too: the new file gets the original owner back).
 */
export type BackfillSummary = { scanned: number; cleaned: number; alreadyClean: number; failed: number; missing: number };
export type BackfillOptions = {
  dryRun?: boolean;
  limit?: number;
  log?: (line: string) => void;
  /** The uid the run acts as (tests); process.getuid() by default. */
  uid?: number;
  /** Called just before a file is replaced (tests use it to delete the video concurrently). */
  beforeReplace?: (key: string) => Promise<void>;
};

const VIDEO_KEY = /^photos\/[0-9a-f]{32}\.(mp4|webm)$/;

export async function backfillVideoMetadata({ dryRun = false, limit, log = console.log, uid = process.getuid?.(), beforeReplace }: BackfillOptions = {}): Promise<BackfillSummary> {
  const root = path.resolve(process.env.STORAGE_DIR ?? "storage");
  const rows = await prisma.photo.findMany({ where: { OR: [{ storageKey: { endsWith: ".mp4" } }, { storageKey: { endsWith: ".webm" } }] }, select: { storageKey: true } });
  const inDb = new Set(rows.map((r) => r.storageKey));
  const files = await readdir(path.join(root, "photos")).catch(() => [] as string[]);
  const keys = [...new Set([...inDb, ...files.map((f) => `photos/${f}`)])].filter((k) => VIDEO_KEY.test(k)).sort();

  const summary: BackfillSummary = { scanned: 0, cleaned: 0, alreadyClean: 0, failed: 0, missing: 0 };
  const failed = (key: string, why: string) => {
    summary.failed++;
    log(`failed   ${key}: ${why} (left as is)`);
  };
  for (const key of keys) {
    if (limit !== undefined && summary.scanned >= limit) break;
    summary.scanned++;
    const file = path.join(root, key);
    let before;
    let input: Buffer;
    try {
      before = await stat(file);
      input = await readFile(file);
    } catch {
      summary.missing++;
      log(`missing  ${key} (in the database, not on disk)`);
      continue;
    }
    if (uid !== undefined && uid !== 0 && uid !== before.uid) {
      failed(key, `owned by uid ${before.uid}, run this as that user`);
      continue;
    }
    let output: Buffer;
    let changed: boolean;
    try {
      ({ output, changed } = await stripVideoMetadataIsolated(input));
    } catch (e) {
      failed(key, (e as Error).message);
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
      await beforeReplace?.(key);
      const replaced = await replaceAtomically(file, output, before, uid === 0, async () => {
        if (inDb.has(key) && (await prisma.photo.count({ where: { storageKey: key } })) === 0) return "its photo was deleted meanwhile";
        const now = await stat(file).catch(() => null);
        if (!now) return "it was deleted meanwhile";
        if (now.ino !== before.ino || now.size !== before.size || now.mtimeMs !== before.mtimeMs) return "it changed meanwhile";
        return null;
      });
      summary.cleaned++;
      log(`cleaned  ${key}${replaced.dirSynced ? "" : " (warning: the folder could not be fsynced)"}`);
    } catch (e) {
      failed(key, (e as Error).message);
    }
  }
  log(`${dryRun ? "[dry run] " : ""}scanned ${summary.scanned}, ${dryRun ? "to clean" : "cleaned"} ${summary.cleaned}, already clean ${summary.alreadyClean}, failed ${summary.failed}, missing ${summary.missing}`);
  return summary;
}

/**
 * Writes `bytes` next to `file` with its mode (and owner when running as root), fsyncs it, checks `stillValid`, renames it
 * over `file` and fsyncs the folder. A folder fsync failure after the rename doesn't undo anything: reported, not thrown.
 */
async function replaceAtomically(file: string, bytes: Buffer, original: { mode: number; uid: number; gid: number }, asRoot: boolean, stillValid: () => Promise<string | null>) {
  const mode = original.mode & 0o777;
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const fh = await open(tmp, "wx", mode);
    try {
      await fh.writeFile(bytes);
      await fh.chmod(mode); // the umask may have narrowed it
      if (asRoot) await fh.chown(original.uid, original.gid);
      await fh.sync();
    } finally {
      await fh.close();
    }
    const why = await stillValid();
    if (why) throw new Error(why);
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
  try {
    const dir = await open(path.dirname(file), "r");
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
    return { dirSynced: true };
  } catch {
    return { dirSynced: false };
  }
}
