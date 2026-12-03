import { dailyFreesAt, formatUtc, QUOTA_MESSAGES, STORAGE_QUOTA_WINDOW_MS, storageQuotaLimits, toMb, type StorageQuota } from "@/lib/storage-quota";
import { prisma } from "./db";
import { AppError } from "./errors";
import { isEnabled } from "./flags";
import { storedSize } from "./storage";
import { mayModerate } from "./super-admin";

/**
 * Storage quota (flag `storageQuota`, off by default; limits and defaults in src/lib/storage-quota.ts). Per account:
 * - bytes stored in any 24 hours: the StorageUpload rows of the window (one per stored file, written by `commit`);
 * - bytes stored in all: the member's photos, videos and covers (sizes read from the disk), model releases (`sizeBytes`) and
 *   feature-request attachments (`size`);
 * - draft collections at once.
 * Moderators (mayModerate) are exempt. While the flag is off nothing here reads or writes anything but the flag, so every
 * upload behaves exactly as before. Mirrored in rust/crates/catalog/src/storage_quota.rs.
 */
export type UploadKind = "photo" | "cover" | "release" | "attachment";

/** The limits that apply to this member, or null (flag off, moderator, unknown account). */
export async function quotaFor(userId: string): Promise<StorageQuota | null> {
  if (!(await isEnabled("storageQuota"))) return null;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, role: true } });
  if (!user || mayModerate(user)) return null;
  return storageQuotaLimits();
}

/** Bytes the member stores now: originals of their collections' photos and videos, covers, model releases, feature-request attachments. */
export async function storedBytes(userId: string): Promise<number> {
  const creator = await prisma.creator.findUnique({ where: { userId }, select: { id: true } });
  const series = creator
    ? await prisma.series.findMany({ where: { creatorId: creator.id }, select: { id: true, coverKey: true, photos: { select: { storageKey: true } } } })
    : [];
  const keys = series.flatMap((s) => [...s.photos.map((p) => p.storageKey), ...(s.coverKey ? [s.coverKey] : [])]);
  const [files, releases, attachments] = await Promise.all([
    Promise.all(keys.map((k) => storedSize(k).catch(() => 0))),
    series.length ? prisma.modelRelease.aggregate({ where: { seriesId: { in: series.map((s) => s.id) } }, _sum: { sizeBytes: true } }) : null,
    prisma.featureRequestAttachment.aggregate({ where: { request: { userId } }, _sum: { size: true } }),
  ]);
  return files.reduce((n, b) => n + b, 0) + (releases?._sum.sizeBytes ?? 0) + (attachments._sum.size ?? 0);
}

type Db = Pick<typeof prisma, "storageUpload">;
const windowUploads = (db: Db, userId: string, now: Date) =>
  db.storageUpload.findMany({
    where: { userId, createdAt: { gt: new Date(now.getTime() - STORAGE_QUOTA_WINDOW_MS) } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { bytes: true, createdAt: true },
  });

function dailyError(uploads: { bytes: number; createdAt: Date }[], size: number, limit: number) {
  const rows = uploads.map((u) => ({ bytes: u.bytes, at: u.createdAt }));
  const freesAt = dailyFreesAt(rows, size, limit)!;
  const used = rows.reduce((n, u) => n + u.bytes, 0);
  return new AppError("STORAGE_QUOTA_REACHED", QUOTA_MESSAGES.daily, { used: toMb(used), limit: toMb(limit), freesAt: formatUtc(freesAt) });
}
const totalError = (used: number, limit: number) => new AppError("STORAGE_QUOTA_REACHED", QUOTA_MESSAGES.total, { used: toMb(used), limit: toMb(limit) });

/**
 * Before an upload is processed: refuses at once when the member has no room left at all (`estimate`: the size sent, to
 * say when it will fit). Returns the gate to `commit` once the file is stored, or null when no quota applies.
 */
export async function openUpload(userId: string, kind: UploadKind, estimate: number) {
  const quota = await quotaFor(userId);
  if (!quota) return null;
  const stored = await storedBytes(userId);
  if (stored >= quota.totalBytes) throw totalError(stored, quota.totalBytes);
  const uploads = await windowUploads(prisma, userId, new Date());
  if (uploads.reduce((n, u) => n + u.bytes, 0) >= quota.dailyBytes) throw dailyError(uploads, Math.max(1, estimate), quota.dailyBytes);
  return {
    /**
     * The file is on disk (`bytes`: its stored size): counts it, or refuses it when it doesn't fit (the caller then deletes
     * it). One member's uploads are counted one at a time (advisory lock), so two parallel uploads can't both take the last room.
     */
    commit: async (bytes: number) => {
      const total = await storedBytes(userId);
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`storage-quota:${userId}`}))`;
        if (total + bytes > quota.totalBytes) throw totalError(total, quota.totalBytes);
        const now = new Date();
        const window = await windowUploads(tx, userId, now);
        if (window.reduce((n, u) => n + u.bytes, 0) + bytes > quota.dailyBytes) throw dailyError(window, bytes, quota.dailyBytes);
        await tx.storageUpload.create({ data: { userId, kind, bytes, createdAt: now } });
        // Rows that left the window count for nothing any more.
        await tx.storageUpload.deleteMany({ where: { userId, createdAt: { lte: new Date(now.getTime() - STORAGE_QUOTA_WINDOW_MS) } } });
      });
    },
  };
}

/** Before a new collection: at most `drafts` collections in draft at once. */
export async function assertDraftRoom(userId: string, creatorId: string) {
  const quota = await quotaFor(userId);
  if (!quota) return;
  const count = await prisma.series.count({ where: { creatorId, status: "DRAFT" } });
  if (count >= quota.drafts) throw new AppError("STORAGE_QUOTA_REACHED", QUOTA_MESSAGES.drafts, { count, max: quota.drafts });
}
