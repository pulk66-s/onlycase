import { randomBytes } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";
import path from "node:path";

/**
 * Writes `bytes` next to `file` with its mode (and owner when running as root), fsyncs it, checks `stillValid`, renames it
 * over `file` and fsyncs the folder. A folder fsync failure after the rename doesn't undo anything: reported, not thrown.
 */
export async function replaceAtomically(file: string, bytes: Buffer, original: { mode: number; uid: number; gid: number }, asRoot: boolean, stillValid: () => Promise<string | null>) {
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
