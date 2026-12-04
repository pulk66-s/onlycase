/**
 * Storage quota (flag `storageQuota`, off by default): the limits and the arithmetic, without the database
 * (src/server/storage-quota.ts applies them). Mirrored in rust/crates/catalog/src/storage_quota.rs.
 *
 * Defaults, set from what the disk holds today (local copy of the beta, 2026-12): a photo is stored as a WebP of about
 * 90 KB (95th percentile 240 KB, largest 1.6 MB), a video at most 50 MB, a collection at most 60 photos.
 * - 2048 MB per rolling 24 hours: a whole collection of 60 videos of 30 MB (1.8 GB) still goes through in one day, while
 *   the upload rate limit alone (120 files an hour) would let one account write about 140 GB of video a day.
 * - 20480 MB stored in all: ten full collections of large videos, or thousands of collections of photos; far above any
 *   real creator today, low enough that a single account can't fill the server's disk.
 * - 10 draft collections at once: a creator works on a few at a time; drafts are never reviewed, so an unbounded number of
 *   them is free storage nobody looks at.
 * Each can be changed without a deploy of code: STORAGE_QUOTA_DAILY_MB, STORAGE_QUOTA_TOTAL_MB, STORAGE_QUOTA_DRAFTS
 * (a positive whole number, at most 9 digits; anything else keeps the default).
 */
export const MB = 1024 * 1024;
export const STORAGE_QUOTA_DEFAULTS = { dailyMb: 2048, totalMb: 20480, drafts: 10 } as const;
export const STORAGE_QUOTA_WINDOW_MS = 24 * 3600_000;
/**
 * The moderators get an email when a member's stored files reach this share of the total limit, so they can raise it or
 * talk to the creator before uploads are refused; and another one when a limit refuses something. At most one email per
 * member and kind (near, daily, total, drafts) in any 24 hours.
 */
export const STORAGE_QUOTA_NEAR_PERCENT = 80;

/** True when `used` bytes reach STORAGE_QUOTA_NEAR_PERCENT of `limit` (whole-number arithmetic, same in Rust). */
export const nearLimit = (used: number, limit: number) => used * 100 >= limit * STORAGE_QUOTA_NEAR_PERCENT;

export type StorageQuota = { dailyBytes: number; totalBytes: number; drafts: number };

/** A positive whole number of at most 9 digits; anything else keeps the default. */
const positive = (raw: string | undefined, fallback: number) => (raw !== undefined && /^\d{1,9}$/.test(raw.trim()) && Number(raw) > 0 ? Number(raw) : fallback);

export function storageQuotaLimits(env: Record<string, string | undefined> = process.env): StorageQuota {
  return {
    dailyBytes: positive(env.STORAGE_QUOTA_DAILY_MB, STORAGE_QUOTA_DEFAULTS.dailyMb) * MB,
    totalBytes: positive(env.STORAGE_QUOTA_TOTAL_MB, STORAGE_QUOTA_DEFAULTS.totalMb) * MB,
    drafts: positive(env.STORAGE_QUOTA_DRAFTS, STORAGE_QUOTA_DEFAULTS.drafts),
  };
}

/** Whole megabytes, rounded up: a few bytes over show as one more MB, never as the limit itself. */
export const toMb = (bytes: number) => Math.ceil(bytes / MB);

/** `2026-12-04 14:05 UTC`, rounded up to the minute (never earlier than the real time). Same text in every language. */
export function formatUtc(at: Date) {
  const minute = new Date(Math.ceil(at.getTime() / 60_000) * 60_000);
  return `${minute.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * When `size` more bytes fit in the rolling window: the uploads of the window (oldest first) leave it 24 hours after they
 * were made; the answer is the moment enough of them have left. `null` when it already fits.
 */
export function dailyFreesAt(uploads: { bytes: number; at: Date }[], size: number, limit: number, windowMs = STORAGE_QUOTA_WINDOW_MS): Date | null {
  const used = uploads.reduce((n, u) => n + u.bytes, 0);
  let excess = used + size - limit;
  if (excess <= 0) return null;
  for (const u of uploads) {
    excess -= u.bytes;
    if (excess <= 0) return new Date(u.at.getTime() + windowMs);
  }
  // Larger than the whole daily limit on its own: it never fits; the window is empty in 24 hours at the latest.
  return new Date((uploads.at(-1)?.at.getTime() ?? Date.now()) + windowMs);
}

/** The three messages (English templates, translated by src/i18n/{fr,es}/server.ts). */
export const QUOTA_MESSAGES = {
  daily: "Daily upload limit reached: you have uploaded {used} MB of your {limit} MB in the last 24 hours. This file will fit from {freesAt}.",
  total: "Storage limit reached: your files take up {used} MB of your {limit} MB. Delete photos, videos or draft collections to make room.",
  drafts: "Draft limit reached: you already have {count} draft collections (maximum {max}). Submit or delete a draft to create a new one.",
} as const;

/** What the moderators' emails say (English templates, translated by src/i18n/{fr,es}/mail.ts). */
export const QUOTA_ALERTS = {
  near: {
    subject: "@{user} has used {percent}% of their storage",
    line: "@{user}'s files take up {used} MB of their {limit} MB. Uploads will be refused past {limit} MB.",
  },
  daily: {
    subject: "@{user} reached the daily upload limit",
    line: "@{user} uploaded {used} MB of their {limit} MB in the last 24 hours. Their uploads are refused until {freesAt}.",
  },
  total: {
    subject: "@{user} reached the storage limit",
    line: "@{user}'s files take up {used} MB of their {limit} MB. Their uploads are refused until they delete files.",
  },
  drafts: {
    subject: "@{user} reached the draft limit",
    line: "@{user} has {count} draft collections (maximum {max}). New collections are refused until they submit or delete a draft.",
  },
  settings: "The limits are set on the server: STORAGE_QUOTA_DAILY_MB, STORAGE_QUOTA_TOTAL_MB, STORAGE_QUOTA_DRAFTS. At most one email per member and limit every 24 hours.",
} as const;
export type QuotaAlertKind = keyof Omit<typeof QUOTA_ALERTS, "settings">;
