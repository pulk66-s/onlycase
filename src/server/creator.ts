import { randomBytes } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { drawConfigSchema, PITY_DISABLED, rareFromOf, type DrawConfig } from "@/lib/draw/config";
import { HANDLE_RE, MAX_PHOTOS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, MIN_RATE, priceError } from "@/lib/creator-rules";
import { DEFAULT_TIERS, defaultRates, MAX_TIERS, MIN_TIERS, parseTiers, shardConfigFromTiers, tierKey, tiersSchema, type Tier } from "@/lib/rarity";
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
      status: "DRAFT", rarities: DEFAULT_TIERS, shardConfig: shardConfigFromTiers(DEFAULT_TIERS),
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

export async function addPhoto(userId: string, seriesId: string, image: Buffer, meta: { title?: string; rarity?: string; isBonus?: boolean }) {
  const { series } = await ownedSeries(userId, seriesId);
  requireDraft(series.status);
  const count = await prisma.photo.count({ where: { seriesId } });
  if (count >= MAX_PHOTOS_PER_SERIES) throw new AppError("INVALID_INPUT", `Une collection contient ${MAX_PHOTOS_PER_SERIES} photos maximum.`);
  const isBonus = meta.isBonus ?? false;
  if (isBonus && (await prisma.photo.count({ where: { seriesId, isBonus: true } })) > 0) {
    throw new AppError("INVALID_INPUT", "Il ne peut y avoir qu'une photo bonus par collection.");
  }
  const tiers = parseTiers(series.rarities);
  if (meta.rarity !== undefined && !tiers.some((t) => t.key === meta.rarity)) throw new AppError("INVALID_INPUT", "Rareté inconnue pour cette collection.");
  const key = await saveImage(image, "photo");
  const title = (meta.title ?? "").trim().slice(0, 60) || `Photo ${count + 1}`;
  // La numérotation est unique par collection ; en cas de course, on réessaie avec le numéro suivant.
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await prisma.photo.aggregate({ where: { seriesId }, _max: { number: true } });
    try {
      return await prisma.photo.create({
        data: { seriesId, number: (last._max.number ?? 0) + 1, title, rarity: isBonus ? tiers[tiers.length - 1].key : (meta.rarity ?? tiers[0].key), storageKey: key, isBonus },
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

export async function updatePhoto(userId: string, photoId: string, input: { title?: string; rarity?: string; isBonus?: boolean }) {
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
      if (input.isBonus) { const t = parseTiers(photo.series.rarities); data.rarity = t[t.length - 1].key; }
    }
    if (input.rarity !== undefined && !(input.isBonus ?? photo.isBonus)) {
      if (!parseTiers(photo.series.rarities).some((t) => t.key === input.rarity)) throw new AppError("INVALID_INPUT", "Rareté inconnue pour cette collection.");
      data.rarity = input.rarity;
    }
  }
  await prisma.photo.update({ where: { id: photoId }, data });
}

export async function deletePhoto(userId: string, photoId: string) {
  const photo = await ownedPhoto(userId, photoId);
  requireDraft(photo.series.status);
  await prisma.photo.delete({ where: { id: photoId } });
  await deleteImage(photo.storageKey);
}

/* ---------- Raretés de la collection ---------- */

export type TierInput = { key?: string; label: string; color: string; shards: number };

/**
 * Remplace les raretés d'une collection en brouillon. `reassign` indique où envoyer les photos d'une rareté supprimée.
 * Si l'ordre ou le nombre de raretés change, les taux des tirages sont remis aux valeurs par défaut (ils sont indexés par rareté).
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
    throw new AppError("INVALID_INPUT", `Raretés : ${MIN_TIERS} à ${MAX_TIERS}, chacune avec un nom unique, une couleur et des éclats par doublon.`);
  }

  const removed = old.filter((o) => !tiers.some((t) => t.key === o.key));
  const moves = new Map<string, string>();
  for (const r of removed) {
    const target = reassign[r.key];
    const used = await prisma.photo.count({ where: { seriesId, rarity: r.key } });
    if (used > 0) {
      if (!target || !tiers.some((t) => t.key === target)) throw new AppError("INVALID_INPUT", `Des photos utilisent encore la rareté « ${r.label} » : choisis une autre rareté pour elles.`);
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
 * Configuration suggérée d'après les photos : taux par défaut (chaque palier ~2,5× moins fréquent) uniquement sur les raretés qui ont des photos,
 * garantie de la rareté la plus haute à 90 si elle contient des photos, « rare ou mieux » toutes les 10 ouvertures s'il existe une rareté intermédiaire.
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

/** Taux (en %, somme 100) et pitié saisis par le créateur → configuration de tirage validée. */
export function buildDrawConfig(tiersCount: number, ratesPercent: number[], pityIn: PityInput): DrawConfig {
  if (ratesPercent.length !== tiersCount) throw new AppError("INVALID_INPUT", "Il faut un taux par rareté.");
  if (ratesPercent.some((r) => !Number.isFinite(r) || r < 0)) throw new AppError("INVALID_INPUT", "Les taux doivent être positifs.");
  const sum = ratesPercent.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > 0.011) throw new AppError("INVALID_INPUT", `Les taux doivent totaliser 100 % (actuellement ${sum.toFixed(2).replace(".", ",")} %).`);
  const rates = ratesPercent.map((r) => r / 100);
  // Absorbe l'arrondi de saisie dans le plus grand taux pour que la somme soit exactement 1.
  const big = rates.indexOf(Math.max(...rates));
  rates[big] += 1 - rates.reduce((a, b) => a + b, 0);

  const hard = pityIn.topHard;
  if (hard !== null && (!Number.isInteger(hard) || hard < 10 || hard > 1000)) throw new AppError("INVALID_INPUT", "La garantie de la rareté la plus haute doit être comprise entre 10 et 1000 ouvertures.");
  const every = pityIn.guaranteeEvery;
  if (every !== null && (!Number.isInteger(every) || every < 2 || every > 1000)) throw new AppError("INVALID_INPUT", "La garantie « rare ou mieux » doit être comprise entre 2 et 1000 ouvertures.");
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
  if (!parsed.success) throw new AppError("INVALID_INPUT", "Pitié invalide : la garantie « rare ou mieux » doit couvrir au moins une rareté intermédiaire avec un taux > 0.");
  return parsed.data;
}

/** Problèmes empêchant de publier / vendre un tirage, d'après les photos de la collection. */
export function caseIssues(tiers: readonly Tier[], photoCounts: Record<string, number>, cfg: DrawConfig): string[] {
  const out: string[] = [];
  tiers.forEach((t, i) => {
    const count = photoCounts[t.key] ?? 0;
    if (count > 0 && cfg.rates[i] < MIN_RATE) out.push(`« ${t.label} » a des photos mais un taux inférieur à ${MIN_RATE * 100} % : elles ne sortiraient jamais.`);
    if (count === 0 && cfg.rates[i] > 0) out.push(`« ${t.label} » a un taux mais aucune photo.`);
  });
  return out;
}

async function photoCountsBy(seriesId: string) {
  const rows = await prisma.photo.groupBy({ by: ["rarity"], where: { seriesId, isBonus: false }, _count: { _all: true } });
  return Object.fromEntries(rows.map((r) => [r.rarity, r._count._all])) as Record<string, number>;
}

export type CaseInput = { name: string; priceCents: number; bundlePriceCents: number; rates?: number[]; pity?: PityInput };

export async function createCase(userId: string, seriesId: string, input: CaseInput) {
  const { series } = await ownedSeries(userId, seriesId);
  const name = input.name.trim();
  if (name.length < 2 || name.length > 60) throw new AppError("INVALID_INPUT", "Nom du tirage : 2 à 60 caractères.");
  checkPrices(input.priceCents, input.bundlePriceCents);
  const tiers = parseTiers(series.rarities);
  const drawConfig = input.rates && input.pity ? buildDrawConfig(tiers.length, input.rates, input.pity) : suggestedConfig(tiers, await photoCountsBy(seriesId));
  if (series.status === "LIVE") {
    const issues = caseIssues(tiers, await photoCountsBy(seriesId), drawConfig);
    if (issues.length) throw new AppError("SERIES_NOT_READY", issues[0]);
  }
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

/**
 * Le prix et le nom changent à tout moment (les anciens achats gardent leur montant). Les taux et la pitié
 * ne changent que tant que le tirage n'a eu aucun achat : ensuite ils sont figés pour que la vérification des tirages reste valide.
 */
export async function updateCase(userId: string, caseId: string, input: { name?: string; priceCents?: number; bundlePriceCents?: number; active?: boolean; rates?: number[]; pity?: PityInput }) {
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
  if (input.rates !== undefined || input.pity !== undefined) {
    if (!input.rates || !input.pity) throw new AppError("INVALID_INPUT", "Envoie les taux et la pitié ensemble.");
    if ((await prisma.purchase.count({ where: { caseId } })) > 0) {
      throw new AppError("SERIES_LOCKED", "Ce tirage a déjà des achats : ses taux sont figés. Crée un nouveau tirage pour changer les probabilités.");
    }
    const tiers = parseTiers(kase.series.rarities);
    const cfg = buildDrawConfig(tiers.length, input.rates, input.pity);
    if (kase.series.status === "LIVE") {
      const issues = caseIssues(tiers, await photoCountsBy(kase.seriesId), cfg);
      if (issues.length) throw new AppError("SERIES_NOT_READY", issues[0]);
    }
    data.drawConfig = cfg;
  }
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

export type Readiness = { photos: boolean; photoCount: number; cases: boolean; kyc: boolean; issues: string[] };

export async function seriesReadiness(creatorKyc: boolean, seriesId: string): Promise<Readiness> {
  const series = await prisma.series.findUniqueOrThrow({ where: { id: seriesId }, include: { cases: true } });
  const tiers = parseTiers(series.rarities);
  const counts = await photoCountsBy(seriesId);
  const photoCount = Object.values(counts).reduce((a, b) => a + b, 0);
  const issues = series.cases.flatMap((c) => caseIssues(tiers, counts, drawConfigSchema.parse(c.drawConfig)).map((m) => `${c.name} : ${m}`));
  return { photos: photoCount >= MIN_PHOTOS_TO_PUBLISH, photoCount, cases: series.cases.length > 0, kyc: creatorKyc, issues };
}

export async function publishSeries(userId: string, seriesId: string, attestRights: boolean) {
  const { creator, series } = await ownedSeries(userId, seriesId);
  requireDraft(series.status);
  if (!attestRights) throw new AppError("CONSENT_REQUIRED", "Certifie les droits et le consentement des personnes représentées pour publier.");
  const r = await seriesReadiness(Boolean(creator.kycVerifiedAt), seriesId);
  if (!r.kyc) throw new AppError("KYC_REQUIRED", "Ton identité doit être vérifiée avant de publier.");
  if (!r.photos) throw new AppError("SERIES_NOT_READY", `Il faut au moins ${MIN_PHOTOS_TO_PUBLISH} photos à collectionner (hors bonus).`);
  if (!r.cases) throw new AppError("SERIES_NOT_READY", "Définis au moins un tirage (prix) avant de publier.");
  if (r.issues.length) throw new AppError("SERIES_NOT_READY", r.issues[0]);
  await prisma.series.update({ where: { id: seriesId }, data: { status: "LIVE", rightsAttestedAt: new Date() } });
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
      tiers: parseTiers(s.rarities),
      suggested: (() => {
        const counts: Record<string, number> = {};
        for (const p of s.photos) if (!p.isBonus) counts[p.rarity] = (counts[p.rarity] ?? 0) + 1;
        const c = suggestedConfig(parseTiers(s.rarities), counts);
        return {
          ratesPercent: c.rates.map((r) => Math.round(r * 10_000) / 100),
          pity: { topHard: c.pity.hard >= PITY_DISABLED ? null : c.pity.hard, guaranteeEvery: c.pity.rareEvery >= PITY_DISABLED ? null : c.pity.rareEvery, guaranteeFrom: rareFromOf(c) },
        };
      })(),
      photos: s.photos.map((p) => ({ id: p.id, number: p.number, title: p.title, rarity: p.rarity, isBonus: p.isBonus, imageUrl: `/api/photos/${p.id}/image` })),
      cases: s.cases.map((c) => {
        const sale = salesBy.get(c.id);
        const gross = sale?._sum.amountCents ?? 0;
        const cfg = drawConfigSchema.parse(c.drawConfig);
        const tiers = parseTiers(s.rarities);
        const counts: Record<string, number> = {};
        for (const p of s.photos) if (!p.isBonus) counts[p.rarity] = (counts[p.rarity] ?? 0) + 1;
        return {
          id: c.id, slug: c.slug, name: c.name, priceCents: c.priceCents, bundlePriceCents: c.bundlePriceCents, active: c.active,
          ratesPercent: cfg.rates.map((r) => Math.round(r * 10_000) / 100),
          pity: {
            topHard: cfg.pity.hard >= PITY_DISABLED ? null : cfg.pity.hard,
            guaranteeEvery: cfg.pity.rareEvery >= PITY_DISABLED ? null : cfg.pity.rareEvery,
            guaranteeFrom: rareFromOf(cfg),
          },
          locked: (sale?._count._all ?? 0) > 0,
          issues: caseIssues(tiers, counts, cfg),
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
    tiers: parseTiers(c.series.rarities).map((t) => ({ label: t.label, color: t.color, count: c.series.photos.filter((p) => p.rarity === t.key).length })),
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
