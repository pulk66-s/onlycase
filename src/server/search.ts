import { z } from "zod";
import { craftCostOf } from "@/lib/draw/config";
import { tiersOrNull } from "@/lib/rarity";
import { releasedPhoto } from "./collection";
import { prisma } from "./db";
import { getFlags } from "./flags";
import { dropCoverUrl, seriesCoverUrl } from "./media-url";
import { rateLimit } from "./ratelimit";

/**
 * Explorer search (`GET /api/search`): creators, series and cases on sale, filtered on data that already exists and sorted
 * on the server. In the « Favoris » tab (`favourites`), the member's starred cases instead, those no longer on sale
 * included (flagged `onSale: false`).
 *
 * Every filter applies to cases; a series or a creator is listed when at least one of its cases passes them. The text
 * matches, ignoring case and accents: a case by its name, its series' title or its creator; a series by its title or its
 * creator; a creator by its name or handle. Without a text and without an explicit type, only cases are listed (all the
 * creators and series on top of them would only repeat the catalogue).
 */

export const SEARCH_TYPES = ["all", "creators", "series", "cases"] as const;
export const SEARCH_SORTS = ["relevance", "newest", "price_asc", "price_desc", "name", "recent"] as const;
export const COLLECTION_FILTERS = ["started", "not_started", "complete"] as const;
/** « Nouveautés »: cases put on sale in the last 30 days. */
export const NEW_DAYS = 30;
export const SEARCH_LIMITS = { creators: 20, series: 24, cases: 60, favourites: 500 } as const;
/** Searches per member and minute: every call reads the whole catalogue, but the field waits for a pause in the typing. */
export const SEARCHES_PER_MINUTE = 120;
export const limitSearch = (userId: string) => rateLimit(`search:${userId}`, SEARCHES_PER_MINUTE, 60_000);

/** A case whose draw settings can't be read is simply not craftable (it must not break the whole search). */
function craftCostOrNull(kase: Parameters<typeof craftCostOf>[0]) {
  try { return craftCostOf(kase); } catch { return null; }
}
const DAY = 86_400_000;

const flag = z.enum(["1", "true"]).optional().transform((v) => v !== undefined);
const cents = z.coerce.number().int().min(0).max(1_000_000).optional();

/** The query string of `GET /api/search` (unknown parameters are ignored, an empty one counts as absent). */
export const searchQuery = z.object({
  q: z.string().max(200).optional().default(""),
  type: z.enum(SEARCH_TYPES).optional().default("all"),
  minCents: cents,
  maxCents: cents,
  new: flag,
  collection: z.enum(COLLECTION_FILTERS).optional(),
  subscribed: flag,
  craftable: flag,
  sort: z.enum(SEARCH_SORTS).optional(),
  favourites: flag,
});
export type SearchFilters = z.output<typeof searchQuery>;

export function parseSearchParams(params: URLSearchParams) {
  const raw: Record<string, string> = {};
  for (const key of Object.keys(searchQuery.shape)) {
    const v = params.get(key);
    if (v !== null && v !== "") raw[key] = v;
  }
  return searchQuery.parse(raw);
}

/** Lower case without accents: « Éclat » matches « eclat ». */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Order of names: folded, then as written (stable and identical in the Rust port, unlike localeCompare). */
const byName = (a: string, b: string) => {
  const fa = fold(a), fb = fold(b);
  return fa < fb ? -1 : fa > fb ? 1 : a < b ? -1 : a > b ? 1 : 0;
};
/** How well a text matches: 3 starts with the search, 2 contains it, 0 not at all. */
const matchScore = (text: string, q: string) => {
  const t = fold(text);
  return t.startsWith(q) ? 3 : t.includes(q) ? 2 : 0;
};

export async function searchCatalog(userId: string, filters: Partial<SearchFilters> = {}) {
  const f = filters;
  const q = fold((f.q ?? "").trim().replace(/^@/, "").trim().slice(0, 50));
  const favouritesOnly = !!f.favourites;
  const type = favouritesOnly ? "cases" : f.type ?? "all";
  const sort = f.sort ?? (favouritesOnly ? "recent" : "relevance");
  const now = Date.now();
  const coversOn = (await getFlags()).caseCovers;

  const rows = await prisma.case.findMany({
    where: favouritesOnly
      ? { favourites: { some: { userId } }, series: { status: { not: "DRAFT" }, takenDownAt: null } }
      : { active: true, series: { status: "LIVE", creator: { active: true } } },
    select: {
      id: true, slug: true, name: true, priceCents: true, bundlePriceCents: true, active: true, createdAt: true, drawConfig: true, coverKey: true,
      favourites: { where: { userId }, select: { createdAt: true } },
      series: {
        select: {
          id: true, slug: true, title: true, coverKey: true, rarities: true, shardConfig: true, status: true, createdAt: true,
          creator: { select: { id: true, userId: true, handle: true, displayName: true, kycVerifiedAt: true, active: true, createdAt: true } },
          photos: { where: { isBonus: false, ...releasedPhoto }, select: { rarity: true } },
        },
      },
    },
  });
  const seriesIds = [...new Set(rows.map((r) => r.series.id))];
  const [owned, completions, balances, subscriptions] = await Promise.all([
    seriesIds.length === 0 ? [] : prisma.$queryRaw<{ seriesId: string; owned: bigint }[]>`
      SELECT p."seriesId", count(*) AS owned
      FROM "InventoryItem" i JOIN "Photo" p ON p."id" = i."photoId"
      WHERE i."userId" = ${userId} AND p."isBonus" = false AND p."seriesId" = ANY(${seriesIds})
      GROUP BY p."seriesId"`,
    prisma.seriesCompletion.findMany({ where: { userId, seriesId: { in: seriesIds } }, select: { seriesId: true } }),
    prisma.shardBalance.findMany({ where: { userId, seriesId: { in: seriesIds } }, select: { seriesId: true, balance: true } }),
    prisma.subscription.findMany({ where: { userId, status: "ACTIVE" }, select: { plan: { select: { creatorId: true } } } }),
  ]);
  const ownedOf = new Map(owned.map((o) => [o.seriesId, Number(o.owned)]));
  const completed = new Set(completions.map((c) => c.seriesId));
  const balanceOf = new Map(balances.map((b) => [b.seriesId, b.balance]));
  const subscribedTo = new Set(subscriptions.map((s) => s.plan.creatorId));

  // A collection whose stored rarities are invalid is left out (logged), not the whole search.
  const items = rows.flatMap((r) => {
    const s = r.series;
    const tiers = tiersOrNull(s.rarities, `collection ${s.slug}`);
    if (!tiers) return [];
    const cost = craftCostOrNull({ drawConfig: r.drawConfig, series: s });
    const total = s.photos.length;
    const mine = ownedOf.get(s.id) ?? 0;
    const complete = completed.has(s.id) || (total > 0 && mine >= total);
    const onSale = r.active && s.status === "LIVE" && s.creator.active;
    return [{
      row: r,
      onSale,
      status: complete ? "complete" : mine > 0 ? "started" : "not_started",
      craftable: onSale && s.creator.userId !== userId && cost !== null && (balanceOf.get(s.id) ?? 0) >= cost,
      hit: {
        slug: r.slug, name: r.name, priceCents: r.priceCents, bundlePriceCents: r.bundlePriceCents, createdAt: r.createdAt,
        series: { slug: s.slug, title: s.title, photoCount: total, coverUrl: dropCoverUrl(r, s, coversOn) },
        creator: { handle: s.creator.handle, displayName: s.creator.displayName },
        tiers: tiers.map((t) => ({ label: t.label, color: t.color, count: s.photos.filter((p) => p.rarity === t.key).length })),
        onSale,
        isNew: now - r.createdAt.getTime() < NEW_DAYS * DAY,
        favourite: r.favourites.length > 0,
        favouritedAt: r.favourites[0]?.createdAt ?? null,
        collection: { owned: mine, total, complete },
      },
    }];
  });

  // The filters, on cases (the text aside).
  const passes = items.filter((it) => {
    const r = it.row;
    if (f.minCents !== undefined && r.priceCents < f.minCents) return false;
    if (f.maxCents !== undefined && r.priceCents > f.maxCents) return false;
    if (f.new && !it.hit.isNew) return false;
    if (f.collection && it.status !== f.collection) return false;
    if (f.subscribed && !subscribedTo.has(r.series.creator.id)) return false;
    if (f.craftable && !it.craftable) return false;
    return true;
  });
  const listAll = !!q || type !== "all";

  // Cases.
  const caseScore = (it: (typeof items)[number]) => {
    if (!q) return 1;
    const r = it.row, c = r.series.creator;
    return Math.max(matchScore(r.name, q), matchScore(r.series.title, q) && 1.5, (matchScore(c.displayName, q) || matchScore(c.handle, q)) && 1);
  };
  const newestFirst = (a: Date, b: Date) => b.getTime() - a.getTime();
  const cases = type === "all" || type === "cases"
    ? passes.map((it) => ({ it, score: caseScore(it) })).filter((x) => x.score > 0).sort((a, b) => {
      const x = a.it.hit, y = b.it.hit;
      const d = sort === "relevance" ? b.score - a.score
        : sort === "price_asc" ? x.priceCents - y.priceCents
        : sort === "price_desc" ? y.priceCents - x.priceCents
        : sort === "name" ? byName(x.name, y.name)
        : sort === "recent" ? newestFirst(x.favouritedAt ?? new Date(0), y.favouritedAt ?? new Date(0))
        : 0;
      return d || newestFirst(x.createdAt, y.createdAt) || (x.slug < y.slug ? -1 : 1);
    }).map((x) => x.it.hit)
    : [];

  // Series: one entry per series with at least one case passing the filters.
  const bySeries = new Map<string, (typeof items)[number][]>();
  for (const it of passes) bySeries.set(it.row.series.id, [...(bySeries.get(it.row.series.id) ?? []), it]);
  const series = (type === "series" || (type === "all" && listAll)) && !favouritesOnly
    ? [...bySeries.values()].map((list) => {
      const s = list[0].row.series, c = s.creator;
      const cheapest = [...list].sort((a, b) => a.row.priceCents - b.row.priceCents || (a.row.slug < b.row.slug ? -1 : 1))[0];
      const score = q ? Math.max(matchScore(s.title, q), (matchScore(c.displayName, q) || matchScore(c.handle, q)) && 1) : 1;
      return {
        score,
        hit: {
          slug: s.slug, title: s.title, createdAt: s.createdAt, coverUrl: s.coverKey ? seriesCoverUrl(s.slug) : null,
          creator: { handle: c.handle, displayName: c.displayName },
          photoCount: s.photos.length, caseCount: list.length,
          /** The case to open from this result: the cheapest one passing the filters. */
          caseSlug: cheapest.row.slug, fromPriceCents: cheapest.row.priceCents,
          collection: cheapest.hit.collection,
        },
      };
    }).filter((x) => x.score > 0).sort((a, b) => {
      const x = a.hit, y = b.hit;
      const d = sort === "relevance" ? b.score - a.score
        : sort === "price_asc" ? x.fromPriceCents - y.fromPriceCents
        : sort === "price_desc" ? y.fromPriceCents - x.fromPriceCents
        : sort === "name" ? byName(x.title, y.title)
        : 0;
      return d || newestFirst(x.createdAt, y.createdAt) || (x.slug < y.slug ? -1 : 1);
    }).map((x) => x.hit)
    : [];

  // Creators: those with at least one case passing the filters.
  const byCreator = new Map<string, (typeof items)[number][]>();
  for (const it of passes) byCreator.set(it.row.series.creator.id, [...(byCreator.get(it.row.series.creator.id) ?? []), it]);
  const creators = (type === "creators" || (type === "all" && listAll)) && !favouritesOnly
    ? [...byCreator.values()].map((list) => {
      const c = list[0].row.series.creator;
      const score = q ? Math.max(matchScore(c.displayName, q), matchScore(c.handle, q)) : 1;
      return {
        score, createdAt: c.createdAt,
        hit: { handle: c.handle, displayName: c.displayName, verified: c.kycVerifiedAt !== null, seriesCount: new Set(list.map((it) => it.row.series.id)).size },
      };
    }).filter((x) => x.score > 0).sort((a, b) => {
      const d = sort === "relevance" ? b.score - a.score : sort === "newest" ? newestFirst(a.createdAt, b.createdAt) : 0;
      return d || byName(a.hit.displayName, b.hit.displayName) || (a.hit.handle < b.hit.handle ? -1 : 1);
    }).map((x) => x.hit)
    : [];

  const caseLimit = favouritesOnly ? SEARCH_LIMITS.favourites : SEARCH_LIMITS.cases;
  return {
    creators: creators.slice(0, SEARCH_LIMITS.creators),
    series: series.slice(0, SEARCH_LIMITS.series),
    cases: cases.slice(0, caseLimit),
    /** Results before the caps above. */
    total: { creators: creators.length, series: series.length, cases: cases.length },
    sort,
  };
}

export type SearchResult = Awaited<ReturnType<typeof searchCatalog>>;
export type CaseHit = SearchResult["cases"][number];
