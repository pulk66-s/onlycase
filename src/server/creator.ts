import { mediaKindOf } from "@/lib/media";
import { randomBytes } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { drawConfigSchema, PITY_DISABLED, rareFromOf, type DrawConfig } from "@/lib/draw/config";
import { HANDLE_RE, MAX_PHOTOS_PER_SERIES, MAX_PREVIEWS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, MIN_RATE, priceError } from "@/lib/creator-rules";
import { isDefaultFx, openingFxSchema, readOpeningFx } from "@/lib/opening-fx";
import { creatorShareOfSales } from "@/lib/revenue-share";
import { DEFAULT_TIERS, defaultRates, MAX_TIERS, MIN_TIERS, parseTiers, shardConfigFromTiers, tierKey, tiersOrNull, tiersSchema, type Tier } from "@/lib/rarity";
import { prisma } from "./db";
import { releasedPhoto } from "./collection";
import { FREE_PROVIDERS } from "./draw";
import { interpolate, type Vars } from "@/i18n/config";
import { AppError } from "./errors";
import { getFlags, isEnabled, requireFlag } from "./flags";
import { assertAgeVerified } from "./jurisdiction";
import { kycState } from "./kyc";
import { isPhotoHeld, isSeriesHeld } from "./legal-hold";
import { checkDepicted, deleteReleaseFiles, depictedForStudio, saveDepicted } from "./model-releases";
import type { DepictedInput } from "@/lib/model-releases";
import { caseCoverUrl, dropCoverUrl, mediaUrls, seriesCoverUrl } from "./media-url";
import { notifyReview } from "./review-alerts";
import { deleteImage, saveImage, storedSize } from "./storage";
import { assertDraftRoom, openUpload } from "./storage-quota";

/**
 * Creator KYC: KYC_VERIFICATION=mock (development only) verifies identity immediately; otherwise the creator verifies at the
 * configured provider (see kyc.ts). Without KYC, a creator cannot publish anything, unless the `kycVerification` flag is off.
 */
const kycMock = () => process.env.KYC_VERIFICATION === "mock" && process.env.NODE_ENV !== "production";

const slugify = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "serie";
const uniqueSlug = (base: string) => `${slugify(base)}-${randomBytes(3).toString("hex")}`;

export async function requireCreator(userId: string) {
  const creator = await prisma.creator.findUnique({ where: { userId } });
  if (!creator || !creator.active) throw new AppError("CREATOR_REQUIRED", "Enable your creator account to continue.");
  return creator;
}

async function ownedSeries(userId: string, seriesId: string) {
  const creator = await requireCreator(userId);
  const series = await prisma.series.findFirst({ where: { id: seriesId, creatorId: creator.id } });
  if (!series) throw new AppError("NOT_FOUND");
  notTakenDown(series);
  return { creator, series };
}
/**
 * A collection under an emergency takedown (src/server/legal.ts) is frozen in the studio: nothing can be edited, added,
 * submitted or deleted until the takedown is lifted. The creator is not told why.
 */
function notTakenDown(series: { takenDownAt: Date | null }) {
  if (series.takenDownAt) throw new AppError("SERIES_LOCKED", "This collection can't be changed right now.");
}
/**
 * Prisma's P2025: the row an update or delete targets is gone, deleted by a concurrent request after the ownership check.
 * The member gets NOT_FOUND (like a missing row at the check), not a 500.
 */
const isMissingRow = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025";
async function orNotFound<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (e) {
    throw isMissingRow(e) ? new AppError("NOT_FOUND") : e;
  }
}
const requireDraft = (status: string) => {
  if (status !== "DRAFT") throw new AppError("SERIES_LOCKED", "This collection is submitted or published: its photos and their rarities can no longer change. Create a new collection.");
};

/* ---------- Creator mode ---------- */

export async function enableCreator(userId: string, input: { handle: string; displayName: string; bio?: string | null; acceptTerms: boolean }) {
  if (!input.acceptTerms) throw new AppError("CONSENT_REQUIRED", "Accept the creator terms to continue.");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  await assertAgeVerified(user, "Your age must be verified to become a creator.");

  const existing = await prisma.creator.findUnique({ where: { userId } });
  const handle = (existing?.handle ?? input.handle).trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) throw new AppError("INVALID_INPUT", "Handle: 3 to 24 characters (a-z, 0-9, _).");
  const displayName = input.displayName.trim();
  if (displayName.length < 2 || displayName.length > 40) throw new AppError("INVALID_INPUT", "Display name: 2 to 40 characters.");
  const bio = input.bio?.trim().slice(0, 300) || null;

  try {
    await prisma.$transaction(async (tx) => {
      if (existing) {
        await tx.creator.update({
          where: { id: existing.id },
          data: { active: true, displayName, bio, kycVerifiedAt: existing.kycVerifiedAt ?? (kycMock() ? new Date() : null) },
        });
      } else {
        await tx.creator.create({ data: { userId, handle, displayName, bio, kycVerifiedAt: kycMock() ? new Date() : null } });
      }
      if (user.role === "USER") await tx.user.update({ where: { id: userId }, data: { role: "CREATOR" } });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError("HANDLE_TAKEN", "This handle is already taken.");
    throw e;
  }
}

/** Reverts to a regular account: no more selling, but collections already obtained by buyers stay intact. */
export async function disableCreator(userId: string) {
  const creator = await prisma.creator.findUnique({ where: { userId } });
  if (!creator) return;
  await prisma.$transaction([
    prisma.creator.update({ where: { id: creator.id }, data: { active: false } }),
    prisma.case.updateMany({ where: { series: { creatorId: creator.id } }, data: { active: false } }),
    // Subscriptions stop renewing at the end of their period; subscribers keep the openings already credited.
    prisma.subscriptionPlan.updateMany({ where: { creatorId: creator.id }, data: { active: false } }),
    prisma.user.updateMany({ where: { id: userId, role: "CREATOR" }, data: { role: "USER" } }),
  ]);
}

/* ---------- Collections (series) ---------- */

export async function createSeries(userId: string, input: { title: string; description?: string | null }) {
  const creator = await requireCreator(userId);
  const title = input.title.trim();
  if (title.length < 2 || title.length > 60) throw new AppError("INVALID_INPUT", "Title: 2 to 60 characters.");
  await assertDraftRoom(userId, creator.id);
  return prisma.series.create({
    data: {
      creatorId: creator.id, slug: uniqueSlug(title), title, description: input.description?.trim().slice(0, 500) || null,
      status: "DRAFT", rarities: DEFAULT_TIERS, shardConfig: shardConfigFromTiers(DEFAULT_TIERS),
    },
  });
}

/**
 * `combatAllowed`: the creator's consent to card combat with this collection's photos (off by default). Only the creator of the
 * collection can switch it (ownedSeries); switching it off takes the photos out of new games, without any loss for members.
 */
export async function updateSeries(userId: string, seriesId: string, input: { title?: string; description?: string | null; combatAllowed?: boolean }) {
  const { series } = await ownedSeries(userId, seriesId);
  const data: Prisma.SeriesUpdateInput = {};
  if (input.title !== undefined) {
    const t = input.title.trim();
    if (t.length < 2 || t.length > 60) throw new AppError("INVALID_INPUT", "Title: 2 to 60 characters.");
    data.title = t;
  }
  if (input.description !== undefined) data.description = input.description?.trim().slice(0, 500) || null;
  if (input.combatAllowed === undefined) {
    await orNotFound(prisma.series.update({ where: { id: seriesId }, data }));
    return;
  }
  // A legal consent: every real switch is recorded (CombatConsent: collection, creator, member who acted, on/off, date).
  await orNotFound(prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ combatAllowedAt: Date | null }[]>`SELECT "combatAllowedAt" FROM "Series" WHERE "id" = ${seriesId} FOR UPDATE`;
    if (!row) throw new AppError("NOT_FOUND");
    if (input.combatAllowed !== (row.combatAllowedAt !== null)) {
      const at = new Date();
      data.combatAllowedAt = input.combatAllowed ? at : null;
      await tx.combatConsent.create({ data: { seriesId, creatorId: series.creatorId, userId, allowed: input.combatAllowed!, createdAt: at } });
    }
    await tx.series.update({ where: { id: seriesId }, data });
  }));
}

export async function deleteSeries(userId: string, seriesId: string) {
  const { series } = await ownedSeries(userId, seriesId);
  requireDraft(series.status);
  // Evidence under a legal hold (src/server/legal.ts) is never destroyed; the creator is not told why.
  if (await isSeriesHeld(prisma, seriesId)) throw new AppError("SERIES_LOCKED", "This collection can't be deleted right now.");
  const photos = await prisma.photo.findMany({ where: { seriesId }, select: { storageKey: true } });
  const purchases = await prisma.purchase.count({ where: { case: { seriesId } } });
  if (purchases > 0) throw new AppError("SERIES_LOCKED", "This collection already has purchases.");
  // A draft never went online: its model releases (if any) go with it. The rows cascade; the encrypted files are removed here.
  const releases = await prisma.modelRelease.findMany({ where: { seriesId }, select: { storageKey: true } });
  const caseCovers = await prisma.case.findMany({ where: { seriesId, coverKey: { not: null } }, select: { coverKey: true } });
  await orNotFound(prisma.$transaction([
    prisma.case.deleteMany({ where: { seriesId } }),
    prisma.photo.deleteMany({ where: { seriesId } }),
    prisma.series.delete({ where: { id: seriesId } }),
  ]));
  await Promise.all([...photos.map((p) => deleteImage(p.storageKey)), deleteImage(series.coverKey), ...caseCovers.map((c) => deleteImage(c.coverKey)), deleteReleaseFiles(releases.map((r) => r.storageKey))]);
}

export async function setCover(userId: string, seriesId: string, image: Buffer) {
  const { series } = await ownedSeries(userId, seriesId);
  const quota = await openUpload(userId, "cover", image.length);
  const key = await saveImage(image, "cover");
  try {
    if (quota) await quota.commit(await storedSize(key));
    await prisma.series.update({ where: { id: seriesId }, data: { coverKey: key } });
  } catch (e) {
    // Never leave an orphan file behind: the new cover goes if the collection can't point at it.
    // A collection deleted meanwhile (P2025): same cleanup, NOT_FOUND.
    await deleteImage(key);
    throw isMissingRow(e) ? new AppError("NOT_FOUND") : e;
  }
  await deleteImage(series.coverKey);
}

/* ---------- Photos ---------- */

/**
 * A photo added to a live collection joins a rarity that already has photos: the drops' odds per rarity stay the same
 * (the photo only shares its rarity's chance), so they don't need to change and stay verifiable.
 */
async function assertAddableRarity(seriesId: string, rarity: string) {
  if ((await prisma.photo.count({ where: { seriesId, rarity, isBonus: false, ...releasedPhoto } })) === 0) {
    throw new AppError("INVALID_INPUT", "After publication, a photo can only join a rarity that already has photos (the drop odds are locked).");
  }
}

/**
 * `meta.depicted`: with the `modelReleases` flag on, a photo added to a live collection comes with the list of the people
 * depicted, attested again (see model-releases.ts); without it the photo is refused. Ignored for drafts and while the flag is off.
 */
export async function addPhoto(userId: string, seriesId: string, image: Buffer, meta: { title?: string; rarity?: string; isBonus?: boolean; depicted?: DepictedInput[] }) {
  const { creator, series } = await ownedSeries(userId, seriesId);
  // Live collection: the photo waits for a moderator before members can see or draw it.
  const afterPublication = series.status === "LIVE";
  if (series.status === "IN_REVIEW") throw new AppError("SERIES_LOCKED", "This collection is being reviewed: withdraw it from review to change it.");
  if (!afterPublication) requireDraft(series.status);
  const depicted = afterPublication && (await isEnabled("modelReleases")) ? checkDepicted(meta.depicted) : null;
  const count = await prisma.photo.count({ where: { seriesId } });
  if (count >= MAX_PHOTOS_PER_SERIES) throw new AppError("INVALID_INPUT", "A collection can hold at most {max} photos.", { max: MAX_PHOTOS_PER_SERIES });
  const isBonus = meta.isBonus ?? false;
  if (isBonus && afterPublication) throw new AppError("INVALID_INPUT", "The bonus photo can't change after publication.");
  if (isBonus && (await prisma.photo.count({ where: { seriesId, isBonus: true } })) > 0) {
    throw new AppError("INVALID_INPUT", "There can only be one bonus photo per collection.");
  }
  const tiers = parseTiers(series.rarities);
  if (meta.rarity !== undefined && !tiers.some((t) => t.key === meta.rarity)) throw new AppError("INVALID_INPUT", "Unknown rarity for this collection.");
  if (afterPublication) await assertAddableRarity(seriesId, meta.rarity ?? tiers[0].key);
  const alreadyPending = afterPublication && (await prisma.photo.count({ where: { seriesId, pendingAt: { not: null } } })) > 0;
  const quota = await openUpload(userId, "photo", image.length);
  // The image is checked (and stored) first: a refused file never records an attestation.
  const key = await saveImage(image, "photo");
  if (quota) {
    try {
      await quota.commit(await storedSize(key));
    } catch (e) {
      await deleteImage(key);
      throw e;
    }
  }
  if (depicted) {
    try {
      await prisma.$transaction((tx) => saveDepicted(tx, seriesId, depicted, userId));
    } catch (e) {
      await deleteImage(key);
      throw e;
    }
  }
  const title = (meta.title ?? "").trim().slice(0, 60) || `Photo ${count + 1}`;
  // Numbering is unique per collection; on a race, we retry with the next number.
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await prisma.photo.aggregate({ where: { seriesId }, _max: { number: true } });
    let photo;
    try {
      photo = await prisma.photo.create({
        data: {
          seriesId, number: (last._max.number ?? 0) + 1, title, rarity: isBonus ? tiers[tiers.length - 1].key : (meta.rarity ?? tiers[0].key), storageKey: key, isBonus,
          pendingAt: afterPublication ? new Date() : null,
        },
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) { await deleteImage(key); throw e; }
      continue;
    }
    if (afterPublication) {
      // A new photo replaces the reason a previous one was refused for.
      if (series.reviewNote) await prisma.series.update({ where: { id: seriesId }, data: { reviewNote: null } });
      // One email per batch: only the first photo waiting in this collection alerts the moderators.
      if (!alreadyPending) {
        void notifyReview({
          kind: "PHOTOS_SUBMITTED",
          section: "review",
          subject: (t) => t("New photos to review: {title}", { title: series.title }),
          lines: (t) => [t("{creator} (@{handle}) added photos to the live collection \"{title}\".", { creator: creator.displayName, handle: creator.handle, title: series.title })],
        });
      }
    }
    return photo;
  }
  await deleteImage(key);
  throw new AppError("INVALID_INPUT", "Could not add the photo, try again.");
}

async function ownedPhoto(userId: string, photoId: string) {
  const creator = await requireCreator(userId);
  const photo = await prisma.photo.findFirst({ where: { id: photoId, series: { creatorId: creator.id } }, include: { series: true } });
  if (!photo) throw new AppError("NOT_FOUND");
  notTakenDown(photo.series);
  return photo;
}

export async function updatePhoto(userId: string, photoId: string, input: { title?: string; rarity?: string; isBonus?: boolean; isPreview?: boolean }) {
  const photo = await ownedPhoto(userId, photoId);
  const data: Prisma.PhotoUpdateInput = {};
  if (input.title !== undefined) data.title = input.title.trim().slice(0, 60) || photo.title;
  // The teaser doesn't affect the draw, so it stays editable after publication.
  if (input.isPreview !== undefined && input.isPreview !== photo.isPreview) {
    if (input.isPreview && photo.pendingAt) throw new AppError("INVALID_INPUT", "A photo waiting for review can't be a teaser yet.");
    if (input.isPreview && (await prisma.photo.count({ where: { seriesId: photo.seriesId, isPreview: true } })) >= MAX_PREVIEWS_PER_SERIES) {
      throw new AppError("INVALID_INPUT", "At most {max} photos can be used as a preview.", { max: MAX_PREVIEWS_PER_SERIES });
    }
    data.isPreview = input.isPreview;
  }
  if (photo.pendingAt && (input.rarity !== undefined || input.isBonus !== undefined)) {
    // Not in the draw yet: its rarity can still change, among those that already have photos.
    if (input.isBonus) throw new AppError("INVALID_INPUT", "The bonus photo can't change after publication.");
    if (input.rarity !== undefined && input.rarity !== photo.rarity) {
      if (!parseTiers(photo.series.rarities).some((t) => t.key === input.rarity)) throw new AppError("INVALID_INPUT", "Unknown rarity for this collection.");
      await assertAddableRarity(photo.seriesId, input.rarity);
      data.rarity = input.rarity;
    }
  } else if (input.rarity !== undefined || input.isBonus !== undefined) {
    requireDraft(photo.series.status);
    if (input.isBonus !== undefined && input.isBonus !== photo.isBonus) {
      if (input.isBonus && (await prisma.photo.count({ where: { seriesId: photo.seriesId, isBonus: true } })) > 0) {
        throw new AppError("INVALID_INPUT", "There can only be one bonus photo per collection.");
      }
      data.isBonus = input.isBonus;
      if (input.isBonus) { const t = parseTiers(photo.series.rarities); data.rarity = t[t.length - 1].key; }
    }
    if (input.rarity !== undefined && !(input.isBonus ?? photo.isBonus)) {
      if (!parseTiers(photo.series.rarities).some((t) => t.key === input.rarity)) throw new AppError("INVALID_INPUT", "Unknown rarity for this collection.");
      data.rarity = input.rarity;
    }
  }
  await orNotFound(prisma.photo.update({ where: { id: photoId }, data }));
}

export async function deletePhoto(userId: string, photoId: string) {
  const photo = await ownedPhoto(userId, photoId);
  // A photo waiting for review was never drawn: it can go.
  if (!photo.pendingAt) requireDraft(photo.series.status);
  if (await isPhotoHeld(prisma, photoId)) throw new AppError("SERIES_LOCKED", "This photo can't be deleted right now.");
  // Deleted meanwhile: whoever deleted the row removes its files.
  await orNotFound(prisma.photo.delete({ where: { id: photoId } }));
  await deleteImage(photo.storageKey);
}

/* ---------- Collection rarities ---------- */

export type TierInput = { key?: string; label: string; color: string; shards: number };

/**
 * Replaces a draft collection's rarities. `reassign` says where to send the photos of a deleted rarity.
 * If the order or number of rarities changes, the draws' rates are reset to defaults (they are indexed by rarity).
 */
export async function setRarities(userId: string, seriesId: string, input: TierInput[], reassign: Record<string, string> = {}) {
  const { series } = await ownedSeries(userId, seriesId);
  requireDraft(series.status);
  const old = parseTiers(series.rarities);

  const taken: string[] = [];
  const tiers: Tier[] = input.map((t) => {
    const key = t.key && /^[A-Za-z0-9_]{1,24}$/.test(t.key) && !taken.includes(t.key) ? t.key : tierKey(t.label, taken);
    taken.push(key);
    return { key, label: t.label.trim(), color: t.color, shards: t.shards };
  });
  const parsed = tiersSchema.safeParse(tiers);
  if (!parsed.success) {
    throw new AppError("INVALID_INPUT", "Rarities: {min} to {max}, each with a unique name, a color and shards per duplicate.", { min: MIN_TIERS, max: MAX_TIERS });
  }

  const removed = old.filter((o) => !tiers.some((t) => t.key === o.key));
  const moves = new Map<string, string>();
  for (const r of removed) {
    const target = reassign[r.key];
    const used = await prisma.photo.count({ where: { seriesId, rarity: r.key } });
    if (used > 0) {
      if (!target || !tiers.some((t) => t.key === target)) throw new AppError("INVALID_INPUT", "Some photos still use the \"{label}\" rarity: pick another rarity for them.", { label: r.label });
      moves.set(r.key, target);
    }
  }

  const sameLayout = old.length === tiers.length && old.every((o, i) => o.key === tiers[i].key);
  await prisma.$transaction(async (tx) => {
    for (const [from, to] of moves) await tx.photo.updateMany({ where: { seriesId, rarity: from }, data: { rarity: to } });
    await tx.series.update({ where: { id: seriesId }, data: { rarities: tiers, shardConfig: shardConfigFromTiers(tiers) } });
    if (!sameLayout) {
      const rows = await tx.photo.groupBy({ by: ["rarity"], where: { seriesId, isBonus: false }, _count: { _all: true } });
      const counts = Object.fromEntries(rows.map((r) => [r.rarity, r._count._all]));
      await tx.case.updateMany({ where: { seriesId }, data: { drawConfig: suggestedConfig(tiers, counts) } });
    }
  });
  return { ratesReset: !sameLayout };
}

/* ---------- Tirages (cases) ---------- */

function checkPrices(priceCents: number, bundlePriceCents: number) {
  const err = priceError(priceCents, bundlePriceCents);
  if (err) throw new AppError("INVALID_PRICE", err);
}

/**
 * Suggested configuration based on the photos: default rates (each tier ~2.5x less frequent) only on rarities that have photos,
 * highest-rarity guarantee at 90 if it contains photos, "rare or better" every 10 openings if an intermediate rarity exists.
 */
export function suggestedConfig(tiers: readonly Tier[], counts: Record<string, number>): DrawConfig {
  const n = tiers.length;
  const present = tiers.map((t) => (counts[t.key] ?? 0) > 0);
  const m = present.filter(Boolean).length;
  const sub = defaultRates(Math.max(1, m));
  let k = 0;
  const rates = m === 0 ? defaultRates(n) : present.map((p) => (p ? sub[k++] : 0));
  if (m > 0) rates[rates.indexOf(Math.max(...rates))] += 1 - rates.reduce((a, b) => a + b, 0);
  const rareFrom = Math.max(1, Math.floor(n / 2));
  const midOn = m === 0 ? rareFrom <= n - 2 : rates.slice(rareFrom, n - 1).some((r) => r > 0);
  const topOn = m === 0 || present[n - 1];
  return {
    rates,
    pity: {
      softStart: topOn ? 75 : PITY_DISABLED - 2, softStep: 0.06, hard: topOn ? 90 : PITY_DISABLED,
      rareEvery: midOn ? 10 : PITY_DISABLED, rareFrom,
    },
  };
}

export type PityInput = { topHard: number | null; guaranteeEvery: number | null; guaranteeFrom: number };

/** Rates (in %, sum 100) and pity entered by the creator -> validated draw configuration. */
export function buildDrawConfig(tiersCount: number, ratesPercent: number[], pityIn: PityInput): DrawConfig {
  if (ratesPercent.length !== tiersCount) throw new AppError("INVALID_INPUT", "One rate per rarity is required.");
  if (ratesPercent.some((r) => !Number.isFinite(r) || r < 0)) throw new AppError("INVALID_INPUT", "Rates must be positive.");
  const sum = ratesPercent.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > 0.011) throw new AppError("INVALID_INPUT", "Rates must total 100 % (currently {sum} %).", { sum: sum.toFixed(2) });
  const rates = ratesPercent.map((r) => r / 100);
  // Absorbs input rounding into the largest rate so the sum is exactly 1.
  const big = rates.indexOf(Math.max(...rates));
  rates[big] += 1 - rates.reduce((a, b) => a + b, 0);

  const hard = pityIn.topHard;
  if (hard !== null && (!Number.isInteger(hard) || hard < 10 || hard > 1000)) throw new AppError("INVALID_INPUT", "The highest-rarity guarantee must be between 10 and 1000 openings.");
  const every = pityIn.guaranteeEvery;
  if (every !== null && (!Number.isInteger(every) || every < 2 || every > 1000)) throw new AppError("INVALID_INPUT", "The “rare or better” guarantee must be between 2 and 1000 openings.");
  const soft = hard === null ? PITY_DISABLED - 2 : Math.max(1, Math.round(hard * 0.83));
  const cfg = {
    rates,
    pity: {
      softStart: soft,
      softStep: hard === null ? 0.06 : Math.min(1, Math.max(0.001, Number((0.9 / Math.max(1, hard - soft)).toFixed(3)))),
      hard: hard ?? PITY_DISABLED,
      rareEvery: every ?? PITY_DISABLED,
      rareFrom: pityIn.guaranteeFrom,
    },
  };
  const parsed = drawConfigSchema.safeParse(cfg);
  if (!parsed.success) throw new AppError("INVALID_INPUT", "Invalid pity: the “rare or better” guarantee must cover at least one intermediate rarity with a rate > 0.");
  return parsed.data;
}

/** Problems preventing publishing / selling a draw, based on the collection's photos. */
export function caseIssues(tiers: readonly Tier[], photoCounts: Record<string, number>, cfg: DrawConfig): string[] {
  return caseIssuesRaw(tiers, photoCounts, cfg).map(([template, vars]) => interpolate(template, vars));
}

/** Same problems as `caseIssues`, as translatable templates. */
function caseIssuesRaw(tiers: readonly Tier[], photoCounts: Record<string, number>, cfg: DrawConfig): [string, Vars][] {
  const out: [string, Vars][] = [];
  tiers.forEach((t, i) => {
    const count = photoCounts[t.key] ?? 0;
    if (count > 0 && cfg.rates[i] < MIN_RATE) out.push(["\"{label}\" has photos but a rate below {min}%: they would never come up.", { label: t.label, min: MIN_RATE * 100 }]);
    if (count === 0 && cfg.rates[i] > 0) out.push(["\"{label}\" has a rate but no photos.", { label: t.label }]);
  });
  return out;
}

async function photoCountsBy(seriesId: string) {
  const rows = await prisma.photo.groupBy({ by: ["rarity"], where: { seriesId, isBonus: false, ...releasedPhoto }, _count: { _all: true } });
  return Object.fromEntries(rows.map((r) => [r.rarity, r._count._all])) as Record<string, number>;
}

export type CaseInput = { name: string; priceCents: number; bundlePriceCents: number; rates?: number[]; pity?: PityInput };

export async function createCase(userId: string, seriesId: string, input: CaseInput) {
  const { series } = await ownedSeries(userId, seriesId);
  const name = input.name.trim();
  if (name.length < 2 || name.length > 60) throw new AppError("INVALID_INPUT", "Draw name: 2 to 60 characters.");
  checkPrices(input.priceCents, input.bundlePriceCents);
  const tiers = parseTiers(series.rarities);
  const drawConfig = input.rates && input.pity ? buildDrawConfig(tiers.length, input.rates, input.pity) : suggestedConfig(tiers, await photoCountsBy(seriesId));
  if (series.status === "LIVE") {
    const issues = caseIssuesRaw(tiers, await photoCountsBy(seriesId), drawConfig);
    if (issues.length) throw new AppError("SERIES_NOT_READY", ...issues[0]);
  }
  return prisma.case.create({
    data: { seriesId, slug: uniqueSlug(name), name, priceCents: input.priceCents, bundlePriceCents: input.bundlePriceCents, drawConfig, active: true },
  });
}

async function ownedCase(userId: string, caseId: string) {
  const creator = await requireCreator(userId);
  const kase = await prisma.case.findFirst({ where: { id: caseId, series: { creatorId: creator.id } }, include: { series: true } });
  if (!kase) throw new AppError("NOT_FOUND");
  notTakenDown(kase.series);
  return kase;
}

/**
 * Price and name can change at any time (past purchases keep their amount). Rates and pity
 * can only change while the draw has had no purchases: after that they are frozen so draw verification stays valid.
 */
export async function updateCase(userId: string, caseId: string, input: { name?: string; priceCents?: number; bundlePriceCents?: number; active?: boolean; rates?: number[]; pity?: PityInput; openingFx?: unknown }) {
  const kase = await ownedCase(userId, caseId);
  const priceCents = input.priceCents ?? kase.priceCents;
  const bundlePriceCents = input.bundlePriceCents ?? kase.bundlePriceCents;
  if (input.priceCents !== undefined || input.bundlePriceCents !== undefined) checkPrices(priceCents, bundlePriceCents);
  const data: Prisma.CaseUpdateInput = { priceCents, bundlePriceCents };
  if (input.name !== undefined) {
    const n = input.name.trim();
    if (n.length < 2 || n.length > 60) throw new AppError("INVALID_INPUT", "Draw name: 2 to 60 characters.");
    data.name = n;
  }
  if (input.active !== undefined) data.active = input.active;
  // Opening effects are cosmetic: they can change at any time, even after purchases. null resets to the platform defaults.
  if (input.openingFx !== undefined) {
    const fx = input.openingFx === null ? null : openingFxSchema.safeParse(input.openingFx);
    if (fx && !fx.success) throw new AppError("INVALID_INPUT", "Invalid opening effects.");
    data.openingFx = fx === null || isDefaultFx(fx.data) ? Prisma.DbNull : fx.data;
  }
  if (input.rates !== undefined || input.pity !== undefined) {
    if (!input.rates || !input.pity) throw new AppError("INVALID_INPUT", "Send the rates and the pity together.");
    if ((await prisma.purchase.count({ where: { caseId } })) > 0) {
      throw new AppError("SERIES_LOCKED", "This draw already has purchases: its rates are frozen. Create a new draw to change the probabilities.");
    }
    const tiers = parseTiers(kase.series.rarities);
    const cfg = buildDrawConfig(tiers.length, input.rates, input.pity);
    if (kase.series.status === "LIVE") {
      const issues = caseIssuesRaw(tiers, await photoCountsBy(kase.seriesId), cfg);
      if (issues.length) throw new AppError("SERIES_NOT_READY", ...issues[0]);
    }
    data.drawConfig = cfg;
  }
  await prisma.case.update({ where: { id: caseId }, data });
}

export async function deleteCase(userId: string, caseId: string) {
  const kase = await ownedCase(userId, caseId);
  if ((await prisma.purchase.count({ where: { caseId: kase.id } })) > 0) {
    throw new AppError("SERIES_LOCKED", "This draw already has purchases: deactivate it instead of deleting it.");
  }
  if ((await prisma.subscriptionPlan.count({ where: { caseId: kase.id } })) > 0) {
    throw new AppError("SERIES_LOCKED", "A subscription gives openings of this draw: delete or withdraw the subscription first.");
  }
  await prisma.case.delete({ where: { id: caseId } });
  await deleteImage(kase.coverKey);
}

/**
 * The drop's own image (flag `caseCovers`), shown wherever the drop is instead of the collection's cover. Like the cover, it is
 * cosmetic and public behind the login: it can change at any time, even after purchases, and counts in the storage quota.
 */
export async function setCaseCover(userId: string, caseId: string, image: Buffer) {
  await requireFlag("caseCovers");
  const kase = await ownedCase(userId, caseId);
  const quota = await openUpload(userId, "cover", image.length);
  const key = await saveImage(image, "cover");
  try {
    if (quota) await quota.commit(await storedSize(key));
    await prisma.case.update({ where: { id: kase.id }, data: { coverKey: key } });
  } catch (e) {
    // Never leave an orphan file behind; a drop deleted meanwhile (P2025): same cleanup, NOT_FOUND.
    await deleteImage(key);
    throw isMissingRow(e) ? new AppError("NOT_FOUND") : e;
  }
  await deleteImage(kase.coverKey);
}

/** Back to the collection's cover. Allowed even while `caseCovers` is off, so a creator can always take an image down. */
export async function removeCaseCover(userId: string, caseId: string) {
  const kase = await ownedCase(userId, caseId);
  if (!kase.coverKey) return;
  await orNotFound(prisma.case.update({ where: { id: kase.id }, data: { coverKey: null } }));
  await deleteImage(kase.coverKey);
}

/* ---------- Publication ---------- */

export type Readiness = { photos: boolean; photoCount: number; cases: boolean; kyc: boolean; issues: string[] };

export async function seriesReadiness(creatorKyc: boolean, seriesId: string): Promise<Readiness> {
  const series = await prisma.series.findUniqueOrThrow({ where: { id: seriesId }, include: { cases: true } });
  const tiers = parseTiers(series.rarities);
  const counts = await photoCountsBy(seriesId);
  const photoCount = Object.values(counts).reduce((a, b) => a + b, 0);
  const issues = series.cases.flatMap((c) => caseIssues(tiers, counts, drawConfigSchema.parse(c.drawConfig)).map((m) => `${c.name}: ${m}`));
  return { photos: photoCount >= MIN_PHOTOS_TO_PUBLISH, photoCount, cases: series.cases.length > 0, kyc: creatorKyc, issues };
}

/**
 * Submits a draft collection for review: it goes live only once a moderator approves it (see `approveSeries`).
 * With the `modelReleases` flag on, the single certification is not enough: `depicted` lists the people depicted (an
 * adult who consented each), recorded with the submission. Flag off: `depicted` is ignored, as before.
 */
export async function publishSeries(userId: string, seriesId: string, attestRights: boolean, depictedInput?: DepictedInput[]) {
  const { creator, series } = await ownedSeries(userId, seriesId);
  requireDraft(series.status);
  if (!attestRights) throw new AppError("CONSENT_REQUIRED", "Certify the rights and the consent of the people depicted in order to publish.");
  const depicted = (await isEnabled("modelReleases")) ? checkDepicted(depictedInput) : null;
  const r = await seriesReadiness(creator.kycVerifiedAt !== null || !(await isEnabled("kycVerification")), seriesId);
  if (!r.kyc) throw new AppError("KYC_REQUIRED", "Your identity must be verified before publishing.");
  if (!r.photos) throw new AppError("SERIES_NOT_READY", "At least {min} collectible photos are required (excluding the bonus).", { min: MIN_PHOTOS_TO_PUBLISH });
  if (!r.cases) throw new AppError("SERIES_NOT_READY", "Define at least one draw (price) before publishing.");
  if (r.issues.length) {
    const tiers = parseTiers(series.rarities);
    const counts = await photoCountsBy(seriesId);
    for (const c of await prisma.case.findMany({ where: { seriesId }, orderBy: { createdAt: "asc" } })) {
      const first = caseIssuesRaw(tiers, counts, drawConfigSchema.parse(c.drawConfig))[0];
      if (first) throw new AppError("SERIES_NOT_READY", `{name}: ${first[0]}`, { ...first[1], name: c.name });
    }
  }
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    if (depicted) await saveDepicted(tx, seriesId, depicted, userId, now);
    await tx.series.update({ where: { id: seriesId }, data: { status: "IN_REVIEW", rightsAttestedAt: now, reviewNote: null } });
  });
  void notifyReview({
    kind: "SERIES_SUBMITTED",
    section: "review",
    subject: (t) => t("Collection to review: {title}", { title: series.title }),
    lines: (t) => [t("{creator} (@{handle}) submitted the collection \"{title}\" ({n} photos).", { creator: creator.displayName, handle: creator.handle, title: series.title, n: r.photoCount })],
  });
}

/** Takes a collection back from review to draft, to change it before resubmitting. */
export async function withdrawSeries(userId: string, seriesId: string) {
  const { series } = await ownedSeries(userId, seriesId);
  if (series.status !== "IN_REVIEW") throw new AppError("INVALID_INPUT", "This collection is not being reviewed.");
  await prisma.series.update({ where: { id: seriesId, status: "IN_REVIEW" }, data: { status: "DRAFT" } });
}

/* ---------- Reading ---------- */

/** Everything the creator studio needs: profile, collections with photos and draws, sales. */
export async function getStudio(userId: string) {
  const creator = await prisma.creator.findUnique({ where: { userId } });
  if (!creator) return { creator: null, series: [] };

  const series = await prisma.series.findMany({
    where: { creatorId: creator.id },
    orderBy: { createdAt: "desc" },
    include: { photos: { orderBy: { number: "asc" } }, cases: { orderBy: { createdAt: "asc" } } },
  });
  const caseIds = series.flatMap((s) => s.cases.map((c) => c.id));
  const [sales, openings, priced] = await Promise.all([
    prisma.purchase.groupBy({ by: ["caseId"], where: { caseId: { in: caseIds }, status: "FULFILLED", provider: { notIn: FREE_PROVIDERS } }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.opening.groupBy({ by: ["caseId"], where: { caseId: { in: caseIds } }, _count: { _all: true } }),
    prisma.$queryRaw<{ caseId: string; amountCents: number; netCents: number | null; count: bigint }[]>`
      SELECT p."caseId", p."amountCents", i."netCents", COUNT(*) AS count
      FROM "Purchase" p LEFT JOIN "Invoice" i ON i."purchaseId" = p."id"
      WHERE p."caseId" = ANY(${caseIds}) AND p."status" = 'FULFILLED' AND p."provider" <> ALL(${FREE_PROVIDERS})
      GROUP BY 1, 2, 3`,
  ]);
  const salesBy = new Map(sales.map((s) => [s.caseId, s]));
  const shareBy = (caseId: string) => creatorShareOfSales(priced.filter((r) => r.caseId === caseId), creator.revenueShareBps);
  const openingsBy = new Map(openings.map((o) => [o.caseId, o._count._all]));
  const kyc = await kycState(creator);
  const urls = await mediaUrls(userId);
  const depicted = await depictedForStudio(series.map((s) => s.id));

  return {
    creator: {
      handle: creator.handle, displayName: creator.displayName, bio: creator.bio, active: creator.active,
      kycVerified: creator.kycVerifiedAt !== null, ...kyc, revenueShareBps: creator.revenueShareBps, publicPage: creator.publicPage,
    },
    series: series.map((s) => ({
      id: s.id, slug: s.slug, title: s.title, description: s.description, status: s.status, reviewNote: s.reviewNote,
      coverUrl: s.coverKey ? seriesCoverUrl(s.slug) : null, rightsAttested: s.rightsAttestedAt !== null, combatAllowed: s.combatAllowedAt !== null,
      depicted: depicted.get(s.id) ?? [],
      tiers: parseTiers(s.rarities),
      suggested: (() => {
        const counts: Record<string, number> = {};
        for (const p of s.photos) if (!p.isBonus && !p.pendingAt) counts[p.rarity] = (counts[p.rarity] ?? 0) + 1;
        const c = suggestedConfig(parseTiers(s.rarities), counts);
        return {
          ratesPercent: c.rates.map((r) => Math.round(r * 10_000) / 100),
          pity: { topHard: c.pity.hard >= PITY_DISABLED ? null : c.pity.hard, guaranteeEvery: c.pity.rareEvery >= PITY_DISABLED ? null : c.pity.rareEvery, guaranteeFrom: rareFromOf(c) },
        };
      })(),
      photos: s.photos.map((p) => ({ id: p.id, number: p.number, title: p.title, rarity: p.rarity, isBonus: p.isBonus, isPreview: p.isPreview, hidden: p.hiddenAt !== null, pending: p.pendingAt !== null, imageUrl: urls.photo(p.id), kind: mediaKindOf(p.storageKey) })),
      cases: s.cases.map((c) => {
        const sale = salesBy.get(c.id);
        const gross = sale?._sum.amountCents ?? 0;
        const cfg = drawConfigSchema.parse(c.drawConfig);
        const tiers = parseTiers(s.rarities);
        const counts: Record<string, number> = {};
        for (const p of s.photos) if (!p.isBonus && !p.pendingAt) counts[p.rarity] = (counts[p.rarity] ?? 0) + 1;
        return {
          id: c.id, slug: c.slug, name: c.name, priceCents: c.priceCents, bundlePriceCents: c.bundlePriceCents, active: c.active,
          /** The drop's own image (flag `caseCovers`), null when it shows the collection's cover. */
          coverUrl: c.coverKey ? caseCoverUrl(c.slug) : null,
          ratesPercent: cfg.rates.map((r) => Math.round(r * 10_000) / 100),
          pity: {
            topHard: cfg.pity.hard >= PITY_DISABLED ? null : cfg.pity.hard,
            guaranteeEvery: cfg.pity.rareEvery >= PITY_DISABLED ? null : cfg.pity.rareEvery,
            guaranteeFrom: rareFromOf(cfg),
          },
          openingFx: readOpeningFx(c.openingFx),
          locked: (sale?._count._all ?? 0) > 0,
          issues: caseIssues(tiers, counts, cfg),
          purchases: sale?._count._all ?? 0, openings: openingsBy.get(c.id) ?? 0, grossCents: gross,
          creatorShareCents: shareBy(c.id),
        };
      }),
    })),
  };
}

/** Cases on sale: active, collection published, creator active. */
export async function listMarketplace() {
  const cases = await prisma.case.findMany({
    where: { active: true, series: { status: "LIVE", creator: { active: true } } },
    orderBy: { createdAt: "desc" },
    include: { series: { include: { creator: true, photos: { where: { isBonus: false, ...releasedPhoto }, select: { rarity: true } } } } },
  });
  const on = (await getFlags()).caseCovers;
  // A case whose collection has invalid stored rarities is left out (logged): it could not be opened anyway, and one bad
  // row must not take down the marketplace and every creator's page (getCreatorPublic lists from here).
  return cases.flatMap((c) => {
    const tiers = tiersOrNull(c.series.rarities, `collection ${c.series.slug}`);
    return tiers ? [{
      slug: c.slug, name: c.name, priceCents: c.priceCents, bundlePriceCents: c.bundlePriceCents,
      // A drop's listing shows the drop's own image when it has one (flag `caseCovers`), else the collection's cover.
      series: { slug: c.series.slug, title: c.series.title, photoCount: c.series.photos.length, coverUrl: dropCoverUrl(c, c.series, on) },
      creator: { handle: c.series.creator.handle, displayName: c.series.creator.displayName },
      tiers: tiers.map((t) => ({ label: t.label, color: t.color, count: c.series.photos.filter((p) => p.rarity === t.key).length })),
    }] : [];
  });
}

export async function getCreatorPublic(handle: string) {
  const creator = await prisma.creator.findUnique({ where: { handle: handle.toLowerCase() } });
  if (!creator || !creator.active) throw new AppError("NOT_FOUND");
  const all = await listMarketplace();
  return {
    creatorId: creator.id, handle: creator.handle, displayName: creator.displayName, bio: creator.bio, verified: creator.kycVerifiedAt !== null,
    cases: all.filter((c) => c.creator.handle === creator.handle),
  };
}

/**
 * Collections in which the user owns at least one photo, most recently obtained first.
 * Each one also carries its shard balance, its completion, its spare copies, per rarity the photos owned out of the total
 * (bonus excluded) and the thumbnails of the (up to) 4 photos obtained last: enough for the Collection tab's series
 * cards without loading every collection.
 */
export async function listMyCollections(userId: string) {
  // One row per collection (counted in the database), rather than loading every photo of every series for each owned item.
  const owned = await prisma.$queryRaw<{ seriesId: string; owned: bigint; spares: bigint; last: Date }[]>`
    SELECT p."seriesId", count(*) AS owned, sum(i."quantity" - 1) AS spares, max(i."firstObtainedAt") AS last
    FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId"
    WHERE i."userId" = ${userId} AND p."isBonus" = false
    GROUP BY p."seriesId" ORDER BY last DESC`;
  if (owned.length === 0) return [];
  const ids = owned.map((o) => o.seriesId);
  const [perRarity, series, balances, completions, recent] = await Promise.all([
    prisma.$queryRaw<{ seriesId: string; rarity: string; owned: bigint }[]>`
      SELECT p."seriesId", p."rarity", count(*) AS owned
      FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId"
      WHERE i."userId" = ${userId} AND p."isBonus" = false
      GROUP BY p."seriesId", p."rarity"`,
    prisma.series.findMany({
      where: { id: { in: ids }, takenDownAt: null },
      select: {
        id: true, slug: true, title: true, coverKey: true, rarities: true, creator: { select: { displayName: true, handle: true } },
        photos: { where: { isBonus: false, ...releasedPhoto }, select: { rarity: true } },
      },
    }),
    prisma.shardBalance.findMany({ where: { userId, seriesId: { in: ids } }, select: { seriesId: true, balance: true } }),
    prisma.seriesCompletion.findMany({ where: { userId, seriesId: { in: ids } }, select: { seriesId: true, completedAt: true } }),
    // Owned photos with a thumbnail (images still online), most recently obtained first.
    prisma.inventoryItem.findMany({
      where: { userId, photo: { seriesId: { in: ids }, isBonus: false, hiddenAt: null } },
      orderBy: [{ firstObtainedAt: "desc" }, { photo: { number: "asc" } }],
      select: { photoId: true, photo: { select: { seriesId: true, storageKey: true } } },
    }),
  ]);
  const urls = await mediaUrls(userId);
  const thumbsOf = new Map<string, string[]>();
  for (const r of recent) {
    const list = thumbsOf.get(r.photo.seriesId) ?? [];
    if (list.length < 4 && mediaKindOf(r.photo.storageKey) === "image") list.push(urls.photo(r.photoId, "thumb"));
    thumbsOf.set(r.photo.seriesId, list);
  }
  const ownedOf = new Map(perRarity.map((r) => [`${r.seriesId}/${r.rarity}`, Number(r.owned)]));
  const byId = new Map(series.map((s) => [s.id, s]));
  const balanceOf = new Map(balances.map((b) => [b.seriesId, b.balance]));
  const completedOf = new Map(completions.map((c) => [c.seriesId, c.completedAt]));
  return owned.flatMap((o) => {
    const s = byId.get(o.seriesId);
    if (!s) return [];
    return [{
      slug: s.slug, title: s.title, creator: s.creator, owned: Number(o.owned), total: s.photos.length,
      coverUrl: s.coverKey ? seriesCoverUrl(s.slug) : null,
      shardBalance: balanceOf.get(s.id) ?? 0,
      completedAt: completedOf.get(s.id) ?? null,
      duplicates: Number(o.spares),
      thumbUrls: thumbsOf.get(s.id) ?? [],
      // From most common to rarest, like the collection's rarities.
      tiers: parseTiers(s.rarities).map((t) => ({
        key: t.key, label: t.label, color: t.color,
        owned: ownedOf.get(`${s.id}/${t.key}`) ?? 0,
        total: s.photos.filter((p) => p.rarity === t.key).length,
      })),
    }];
  });
}

export const CREATOR_SEARCH_LIMIT = 20;

/** Search by handle (@handle) or display name, case-insensitive. Only active creators with a published series are visible. */
export async function searchCreators(query: string) {
  const q = query.trim().replace(/^@/, "").slice(0, 50);
  const rows = await prisma.creator.findMany({
    where: {
      active: true,
      series: { some: { status: { in: ["LIVE", "ARCHIVED"] } } },
      ...(q ? { OR: [{ handle: { contains: q, mode: "insensitive" } }, { displayName: { contains: q, mode: "insensitive" } }] } : {}),
    },
    orderBy: [{ displayName: "asc" }, { handle: "asc" }],
    take: CREATOR_SEARCH_LIMIT,
    select: { handle: true, displayName: true, kycVerifiedAt: true, _count: { select: { series: { where: { status: { in: ["LIVE", "ARCHIVED"] } } } } } },
  });
  return rows.map((c) => ({ handle: c.handle, displayName: c.displayName, verified: c.kycVerifiedAt !== null, seriesCount: c._count.series }));
}
