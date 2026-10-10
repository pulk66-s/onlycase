import { randomBytes } from "node:crypto";
import { Prisma, type Rarity } from "@/generated/prisma/client";
import { buildCreatorDrawConfig, DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG, RARITIES } from "@/lib/draw/config";
import { HANDLE_RE, MAX_PHOTOS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, priceError } from "@/lib/creator-rules";
import { prisma } from "./db";
import { AppError } from "./errors";
import { deleteImage, saveImage } from "./storage";

/**
 * KYC créateur : tant qu'aucun prestataire n'est branché, KYC_VERIFICATION=mock (développement uniquement)
 * valide immédiatement l'identité. Sans KYC, un créateur ne peut rien publier.
 * TODO: prestataire d'identité conforme (pièce d'identité + selfie, vérification de la majorité).
 */
const kycMock = () => process.env.KYC_VERIFICATION === "mock" && process.env.NODE_ENV !== "production";

const slugify = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "serie";
const uniqueSlug = (base: string) => `${slugify(base)}-${randomBytes(3).toString("hex")}`;

async function requireCreator(userId: string) {
  const creator = await prisma.creator.findUnique({ where: { userId } });
  if (!creator || !creator.active) throw new AppError("CREATOR_REQUIRED", "Active ton compte créateur pour continuer.");
  return creator;
}

async function ownedSeries(userId: string, seriesId: string) {
  const creator = await requireCreator(userId);
  const series = await prisma.series.findFirst({ where: { id: seriesId, creatorId: creator.id } });
  if (!series) throw new AppError("NOT_FOUND");
  return { creator, series };
}
const requireDraft = (status: string) => {
  if (status !== "DRAFT") throw new AppError("SERIES_LOCKED", "Cette collection est publiée : ses photos et leurs raretés ne peuvent plus changer. Crée une nouvelle collection.");
};

/* ---------- Mode créateur ---------- */

export async function enableCreator(userId: string, input: { handle: string; displayName: string; bio?: string | null; acceptTerms: boolean }) {
  if (!input.acceptTerms) throw new AppError("CONSENT_REQUIRED", "Accepte les conditions créateurs pour continuer.");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!user.ageVerifiedAt) throw new AppError("AGE_NOT_VERIFIED", "Ta majorité doit être vérifiée pour devenir créateur.");

  const existing = await prisma.creator.findUnique({ where: { userId } });
  const handle = (existing?.handle ?? input.handle).trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) throw new AppError("INVALID_INPUT", "Identifiant : 3 à 24 caractères (a-z, 0-9, _).");
  const displayName = input.displayName.trim();
  if (displayName.length < 2 || displayName.length > 40) throw new AppError("INVALID_INPUT", "Nom d'affichage : 2 à 40 caractères.");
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
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError("HANDLE_TAKEN", "Cet identifiant est déjà pris.");
    throw e;
  }
}

/** Repasse en compte simple : plus de vente, mais les collections déjà obtenues par les acheteurs restent intactes. */
export async function disableCreator(userId: string) {
  const creator = await prisma.creator.findUnique({ where: { userId } });
  if (!creator) return;
  await prisma.$transaction([
    prisma.creator.update({ where: { id: creator.id }, data: { active: false } }),
    prisma.case.updateMany({ where: { series: { creatorId: creator.id } }, data: { active: false } }),
    prisma.user.updateMany({ where: { id: userId, role: "CREATOR" }, data: { role: "USER" } }),
  ]);
}

/* ---------- Collections (séries) ---------- */

export async function createSeries(userId: string, input: { title: string; description?: string | null }) {
  const creator = await requireCreator(userId);
  const title = input.title.trim();
  if (title.length < 2 || title.length > 60) throw new AppError("INVALID_INPUT", "Titre : 2 à 60 caractères.");
  return prisma.series.create({
    data: {
      creatorId: creator.id, slug: uniqueSlug(title), title, description: input.description?.trim().slice(0, 500) || null,
      status: "DRAFT", shardConfig: DEFAULT_SHARD_CONFIG,
    },
  });
}

export async function updateSeries(userId: string, seriesId: string, input: { title?: string; description?: string | null }) {
  await ownedSeries(userId, seriesId);
  const data: Prisma.SeriesUpdateInput = {};
  if (input.title !== undefined) {
    const t = input.title.trim();
    if (t.length < 2 || t.length > 60) throw new AppError("INVALID_INPUT", "Titre : 2 à 60 caractères.");
    data.title = t;
  }
  if (input.description !== undefined) data.description = input.description?.trim().slice(0, 500) || null;
  await prisma.series.update({ where: { id: seriesId }, data });
}

export async function deleteSeries(userId: string, seriesId: string) {
  const { series } = await ownedSeries(userId, seriesId);
  requireDraft(series.status);
  const photos = await prisma.photo.findMany({ where: { seriesId }, select: { storageKey: true } });
  const purchases = await prisma.purchase.count({ where: { case: { seriesId } } });
  if (purchases > 0) throw new AppError("SERIES_LOCKED", "Cette collection a déjà des achats.");
  await prisma.$transaction([
    prisma.case.deleteMany({ where: { seriesId } }),
    prisma.photo.deleteMany({ where: { seriesId } }),
    prisma.series.delete({ where: { id: seriesId } }),
  ]);
  await Promise.all([...photos.map((p) => deleteImage(p.storageKey)), deleteImage(series.coverKey)]);
}

export async function setCover(userId: string, seriesId: string, image: Buffer) {
  const { series } = await ownedSeries(userId, seriesId);
  const key = await saveImage(image, "cover");
  await prisma.series.update({ where: { id: seriesId }, data: { coverKey: key } });
  await deleteImage(series.coverKey);
}

/* ---------- Photos ---------- */

export async function addPhoto(userId: string, seriesId: string, image: Buffer, meta: { title?: string; rarity?: Rarity; isBonus?: boolean }) {
  const { series } = await ownedSeries(userId, seriesId);
  requireDraft(series.status);
  const count = await prisma.photo.count({ where: { seriesId } });
  if (count >= MAX_PHOTOS_PER_SERIES) throw new AppError("INVALID_INPUT", `Une collection contient ${MAX_PHOTOS_PER_SERIES} photos maximum.`);
  const isBonus = meta.isBonus ?? false;
  if (isBonus && (await prisma.photo.count({ where: { seriesId, isBonus: true } })) > 0) {
    throw new AppError("INVALID_INPUT", "Il ne peut y avoir qu'une photo bonus par collection.");
  }
  const key = await saveImage(image, "photo");
  const title = (meta.title ?? "").trim().slice(0, 60) || `Photo ${count + 1}`;
  // La numérotation est unique par collection ; en cas de course, on réessaie avec le numéro suivant.
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await prisma.photo.aggregate({ where: { seriesId }, _max: { number: true } });
    try {
      return await prisma.photo.create({
        data: { seriesId, number: (last._max.number ?? 0) + 1, title, rarity: isBonus ? "LEGENDARY" : (meta.rarity ?? "COMMON"), storageKey: key, isBonus },
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) { await deleteImage(key); throw e; }
    }
  }
  await deleteImage(key);
  throw new AppError("INVALID_INPUT", "Impossible d'ajouter la photo, réessaie.");
}

async function ownedPhoto(userId: string, photoId: string) {
  const creator = await requireCreator(userId);
  const photo = await prisma.photo.findFirst({ where: { id: photoId, series: { creatorId: creator.id } }, include: { series: true } });
  if (!photo) throw new AppError("NOT_FOUND");
  return photo;
}

export async function updatePhoto(userId: string, photoId: string, input: { title?: string; rarity?: Rarity; isBonus?: boolean }) {
  const photo = await ownedPhoto(userId, photoId);
  const data: Prisma.PhotoUpdateInput = {};
  if (input.title !== undefined) data.title = input.title.trim().slice(0, 60) || photo.title;
  if (input.rarity !== undefined || input.isBonus !== undefined) {
    requireDraft(photo.series.status);
    if (input.isBonus !== undefined && input.isBonus !== photo.isBonus) {
      if (input.isBonus && (await prisma.photo.count({ where: { seriesId: photo.seriesId, isBonus: true } })) > 0) {
        throw new AppError("INVALID_INPUT", "Il ne peut y avoir qu'une photo bonus par collection.");
      }
      data.isBonus = input.isBonus;
      if (input.isBonus) data.rarity = "LEGENDARY";
    }
    if (input.rarity !== undefined && !(input.isBonus ?? photo.isBonus)) data.rarity = input.rarity;
  }
  await prisma.photo.update({ where: { id: photoId }, data });
}

export async function deletePhoto(userId: string, photoId: string) {
  const photo = await ownedPhoto(userId, photoId);
  requireDraft(photo.series.status);
  await prisma.photo.delete({ where: { id: photoId } });
  await deleteImage(photo.storageKey);
}

/* ---------- Tirages (cases) ---------- */

function checkPrices(priceCents: number, bundlePriceCents: number) {
  const err = priceError(priceCents, bundlePriceCents);
  if (err) throw new AppError("INVALID_PRICE", err);
}

/** Taux d'une case calculés d'après les raretés présentes dans la série (photos tirables uniquement). */
async function configForSeries(seriesId: string) {
  const photos = await prisma.photo.findMany({ where: { seriesId, isBonus: false }, select: { rarity: true } });
  if (photos.length === 0) return DEFAULT_DRAW_CONFIG;
  const present = RARITIES.map((r) => photos.some((p) => p.rarity === r));
  return buildCreatorDrawConfig(present);
}

export async function createCase(userId: string, seriesId: string, input: { name: string; priceCents: number; bundlePriceCents: number }) {
  const { series } = await ownedSeries(userId, seriesId);
  const name = input.name.trim();
  if (name.length < 2 || name.length > 60) throw new AppError("INVALID_INPUT", "Nom du tirage : 2 à 60 caractères.");
  checkPrices(input.priceCents, input.bundlePriceCents);
  // Case d'une collection publiée : les taux sont figés tout de suite. Avant publication ils seront (re)calculés à la publication.
  const drawConfig = series.status === "LIVE" ? await configForSeries(seriesId) : DEFAULT_DRAW_CONFIG;
  return prisma.case.create({
    data: { seriesId, slug: uniqueSlug(name), name, priceCents: input.priceCents, bundlePriceCents: input.bundlePriceCents, drawConfig, active: true },
  });
}

async function ownedCase(userId: string, caseId: string) {
  const creator = await requireCreator(userId);
  const kase = await prisma.case.findFirst({ where: { id: caseId, series: { creatorId: creator.id } }, include: { series: true } });
  if (!kase) throw new AppError("NOT_FOUND");
  return kase;
}

/** Le prix peut changer à tout moment (les anciens achats gardent leur montant) ; les taux, eux, sont figés. */
export async function updateCase(userId: string, caseId: string, input: { name?: string; priceCents?: number; bundlePriceCents?: number; active?: boolean }) {
  const kase = await ownedCase(userId, caseId);
  const priceCents = input.priceCents ?? kase.priceCents;
  const bundlePriceCents = input.bundlePriceCents ?? kase.bundlePriceCents;
  if (input.priceCents !== undefined || input.bundlePriceCents !== undefined) checkPrices(priceCents, bundlePriceCents);
  const data: Prisma.CaseUpdateInput = { priceCents, bundlePriceCents };
  if (input.name !== undefined) {
    const n = input.name.trim();
    if (n.length < 2 || n.length > 60) throw new AppError("INVALID_INPUT", "Nom du tirage : 2 à 60 caractères.");
    data.name = n;
  }
  if (input.active !== undefined) data.active = input.active;
  await prisma.case.update({ where: { id: caseId }, data });
}

export async function deleteCase(userId: string, caseId: string) {
  const kase = await ownedCase(userId, caseId);
  if ((await prisma.purchase.count({ where: { caseId: kase.id } })) > 0) {
    throw new AppError("SERIES_LOCKED", "Ce tirage a déjà des achats : désactive-le plutôt que de le supprimer.");
  }
  await prisma.case.delete({ where: { id: caseId } });
}

/* ---------- Publication ---------- */

export type Readiness = { photos: boolean; photoCount: number; cases: boolean; kyc: boolean };

export async function seriesReadiness(creatorKyc: boolean, seriesId: string): Promise<Readiness> {
  const [photoCount, caseCount] = await Promise.all([
    prisma.photo.count({ where: { seriesId, isBonus: false } }),
    prisma.case.count({ where: { seriesId } }),
  ]);
  return { photos: photoCount >= MIN_PHOTOS_TO_PUBLISH, photoCount, cases: caseCount > 0, kyc: creatorKyc };
}

export async function publishSeries(userId: string, seriesId: string, attestRights: boolean) {
  const { creator, series } = await ownedSeries(userId, seriesId);
  requireDraft(series.status);
  if (!attestRights) throw new AppError("CONSENT_REQUIRED", "Certifie les droits et le consentement des personnes représentées pour publier.");
  const r = await seriesReadiness(Boolean(creator.kycVerifiedAt), seriesId);
  if (!r.kyc) throw new AppError("KYC_REQUIRED", "Ton identité doit être vérifiée avant de publier.");
  if (!r.photos) throw new AppError("SERIES_NOT_READY", `Il faut au moins ${MIN_PHOTOS_TO_PUBLISH} photos à collectionner (hors bonus).`);
  if (!r.cases) throw new AppError("SERIES_NOT_READY", "Définis au moins un tirage (prix) avant de publier.");

  const drawConfig = await configForSeries(seriesId);
  await prisma.$transaction([
    prisma.case.updateMany({ where: { seriesId }, data: { drawConfig } }),
    prisma.series.update({ where: { id: seriesId }, data: { status: "LIVE", rightsAttestedAt: new Date() } }),
  ]);
}

/* ---------- Lecture ---------- */

/** Tout ce dont l'atelier du créateur a besoin : profil, collections avec photos et tirages, ventes. */
export async function getStudio(userId: string) {
  const creator = await prisma.creator.findUnique({ where: { userId } });
  if (!creator) return { creator: null, series: [] };

  const series = await prisma.series.findMany({
    where: { creatorId: creator.id },
    orderBy: { createdAt: "desc" },
    include: { photos: { orderBy: { number: "asc" } }, cases: { orderBy: { createdAt: "asc" } } },
  });
  const caseIds = series.flatMap((s) => s.cases.map((c) => c.id));
  const [sales, openings] = await Promise.all([
    prisma.purchase.groupBy({ by: ["caseId"], where: { caseId: { in: caseIds }, status: "FULFILLED" }, _sum: { amountCents: true }, _count: { _all: true } }),
    prisma.opening.groupBy({ by: ["caseId"], where: { caseId: { in: caseIds } }, _count: { _all: true } }),
  ]);
  const salesBy = new Map(sales.map((s) => [s.caseId, s]));
  const openingsBy = new Map(openings.map((o) => [o.caseId, o._count._all]));

  return {
    creator: {
      handle: creator.handle, displayName: creator.displayName, bio: creator.bio, active: creator.active,
      kycVerified: creator.kycVerifiedAt !== null, revenueShareBps: creator.revenueShareBps,
    },
    series: series.map((s) => ({
      id: s.id, slug: s.slug, title: s.title, description: s.description, status: s.status,
      coverUrl: s.coverKey ? `/api/series/${s.slug}/cover` : null, rightsAttested: s.rightsAttestedAt !== null,
      photos: s.photos.map((p) => ({ id: p.id, number: p.number, title: p.title, rarity: p.rarity, isBonus: p.isBonus, imageUrl: `/api/photos/${p.id}/image` })),
      cases: s.cases.map((c) => {
        const sale = salesBy.get(c.id);
        const gross = sale?._sum.amountCents ?? 0;
        return {
          id: c.id, slug: c.slug, name: c.name, priceCents: c.priceCents, bundlePriceCents: c.bundlePriceCents, active: c.active,
          purchases: sale?._count._all ?? 0, openings: openingsBy.get(c.id) ?? 0, grossCents: gross,
          creatorShareCents: Math.floor((gross * creator.revenueShareBps) / 10_000),
        };
      }),
    })),
  };
}

/** Cases en vente : active, collection publiée, créateur actif. */
export async function listMarketplace() {
  const cases = await prisma.case.findMany({
    where: { active: true, series: { status: "LIVE", creator: { active: true } } },
    orderBy: { createdAt: "desc" },
    include: { series: { include: { creator: true, photos: { where: { isBonus: false }, select: { rarity: true } } } } },
  });
  return cases.map((c) => ({
    slug: c.slug, name: c.name, priceCents: c.priceCents, bundlePriceCents: c.bundlePriceCents,
    series: { slug: c.series.slug, title: c.series.title, photoCount: c.series.photos.length, coverUrl: c.series.coverKey ? `/api/series/${c.series.slug}/cover` : null },
    creator: { handle: c.series.creator.handle, displayName: c.series.creator.displayName },
    rarityCounts: Object.fromEntries(RARITIES.map((r) => [r, c.series.photos.filter((p) => p.rarity === r).length])),
  }));
}

export async function getCreatorPublic(handle: string) {
  const creator = await prisma.creator.findUnique({ where: { handle: handle.toLowerCase() } });
  if (!creator || !creator.active) throw new AppError("NOT_FOUND");
  const all = await listMarketplace();
  return {
    handle: creator.handle, displayName: creator.displayName, bio: creator.bio, verified: creator.kycVerifiedAt !== null,
    cases: all.filter((c) => c.creator.handle === creator.handle),
  };
}

/** Collections dans lesquelles l'utilisateur possède au moins une photo. */
export async function listMyCollections(userId: string) {
  const items = await prisma.inventoryItem.findMany({
    where: { userId, photo: { isBonus: false } },
    select: { photo: { select: { series: { select: { id: true, slug: true, title: true, coverKey: true, creator: { select: { displayName: true, handle: true } }, photos: { where: { isBonus: false }, select: { id: true } } } } } } },
  });
  const bySeries = new Map<string, { series: (typeof items)[number]["photo"]["series"]; owned: number }>();
  for (const it of items) {
    const s = it.photo.series;
    const e = bySeries.get(s.id) ?? { series: s, owned: 0 };
    e.owned++;
    bySeries.set(s.id, e);
  }
  return [...bySeries.values()].map(({ series, owned }) => ({
    slug: series.slug, title: series.title, creator: series.creator, owned, total: series.photos.length,
    coverUrl: series.coverKey ? `/api/series/${series.slug}/cover` : null,
  }));
}

export const CREATOR_SEARCH_LIMIT = 20;

/** Recherche par pseudo (@handle) ou nom affiché, insensible à la casse. Seuls les créateurs actifs avec une série publiée sont visibles. */
export async function searchCreators(query: string) {
  const q = query.trim().replace(/^@/, "").slice(0, 50);
  const rows = await prisma.creator.findMany({
    where: {
      active: true,
      series: { some: { status: { not: "DRAFT" } } },
      ...(q ? { OR: [{ handle: { contains: q, mode: "insensitive" } }, { displayName: { contains: q, mode: "insensitive" } }] } : {}),
    },
    orderBy: [{ displayName: "asc" }, { handle: "asc" }],
    take: CREATOR_SEARCH_LIMIT,
    select: { handle: true, displayName: true, kycVerifiedAt: true, _count: { select: { series: { where: { status: { not: "DRAFT" } } } } } },
  });
  return rows.map((c) => ({ handle: c.handle, displayName: c.displayName, verified: c.kycVerifiedAt !== null, seriesCount: c._count.series }));
}
