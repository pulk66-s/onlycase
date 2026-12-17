import type { Prisma } from "@/generated/prisma/client";
import { tiersOrNull } from "@/lib/rarity";
import { prisma } from "./db";
import { BOT_PREFIX } from "@/lib/demo";
import { AppError } from "./errors";

/**
 * Public web pages of creators (/creators, /creators/<handle>): visible without an account, so they only carry text the
 * creator wrote for the shop window (name, bio, collection titles and descriptions, drops and prices). No image is served
 * there: photos, previews and covers stay behind sign-in.
 */

/** A creator gets a public page while their shop is open, they kept the page on, their account is in good standing and a collection is on sale. */
const PUBLIC_CREATOR = {
  active: true,
  publicPage: true,
  user: { bannedAt: null, deletedAt: null },
  series: { some: { status: "LIVE", cases: { some: { active: true } } } },
} satisfies Prisma.CreatorWhereInput;

const LIVE_SERIES = { status: "LIVE", cases: { some: { active: true } } } satisfies Prisma.SeriesWhereInput;

/** Seeded demo creators ("[Bot] …") have pages too, but search engines are asked not to index them. */
const isDemo = (displayName: string) => displayName.startsWith(BOT_PREFIX);

export async function listPublicCreators() {
  const rows = await prisma.creator.findMany({
    where: PUBLIC_CREATOR,
    orderBy: [{ kycVerifiedAt: { sort: "asc", nulls: "last" } }, { displayName: "asc" }],
    take: 1000,
    select: {
      handle: true, displayName: true, bio: true, kycVerifiedAt: true,
      series: { where: LIVE_SERIES, select: { createdAt: true, _count: { select: { photos: { where: { isBonus: false, pendingAt: null } } } } } },
    },
  });
  return rows.map((c) => ({
    handle: c.handle, displayName: c.displayName, bio: c.bio, verified: c.kycVerifiedAt !== null, demo: isDemo(c.displayName),
    seriesCount: c.series.length,
    photoCount: c.series.reduce((n, s) => n + s._count.photos, 0),
    updatedAt: new Date(Math.max(...c.series.map((s) => s.createdAt.getTime()))),
  }));
}

export type PublicCreator = Awaited<ReturnType<typeof getPublicCreator>>;

/** Throws NOT_FOUND for anyone who should not have a public page (see PUBLIC_CREATOR). */
export async function getPublicCreator(handle: string) {
  const c = await prisma.creator.findFirst({
    where: { ...PUBLIC_CREATOR, handle: handle.toLowerCase() },
    select: {
      handle: true, displayName: true, bio: true, kycVerifiedAt: true, createdAt: true,
      series: {
        where: LIVE_SERIES,
        orderBy: { createdAt: "desc" },
        select: {
          slug: true, title: true, description: true, rarities: true, createdAt: true,
          photos: { where: { isBonus: false, pendingAt: null }, select: { rarity: true } },
          _count: { select: { photos: { where: { isBonus: true } } } },
          cases: { where: { active: true }, orderBy: { priceCents: "asc" }, select: { slug: true, name: true, priceCents: true, bundlePriceCents: true } },
        },
      },
    },
  });
  if (!c) throw new AppError("NOT_FOUND");
  // A collection whose stored rarities are invalid is left out (logged), not the whole page.
  const series = c.series.flatMap((s) => {
    const tiers = tiersOrNull(s.rarities, `collection ${s.slug}`);
    return tiers ? [{
      slug: s.slug, title: s.title, description: s.description, createdAt: s.createdAt,
      photoCount: s.photos.length, hasBonus: s._count.photos > 0,
      tiers: tiers.map((t) => ({ label: t.label, color: t.color, count: s.photos.filter((p) => p.rarity === t.key).length })),
      cases: s.cases,
    }] : [];
  });
  const prices = series.flatMap((s) => s.cases.map((x) => x.priceCents));
  return {
    handle: c.handle, displayName: c.displayName, bio: c.bio, verified: c.kycVerifiedAt !== null, demo: isDemo(c.displayName),
    memberSince: c.createdAt, series,
    photoCount: series.reduce((n, s) => n + s.photoCount, 0),
    fromCents: prices.length ? Math.min(...prices) : null,
    updatedAt: new Date(Math.max(...series.map((s) => s.createdAt.getTime()))),
  };
}

/** Studio switch: show or hide the creator's public page. */
export async function setPublicPage(userId: string, enabled: boolean) {
  const creator = await prisma.creator.findUnique({ where: { userId } });
  if (!creator) throw new AppError("NOT_FOUND");
  await prisma.creator.update({ where: { id: creator.id }, data: { publicPage: enabled } });
}
