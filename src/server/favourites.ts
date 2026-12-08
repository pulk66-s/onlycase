import { prisma } from "./db";
import { AppError } from "./errors";
import { hiddenInReview } from "./review-visibility";
import { searchCatalog } from "./search";

/**
 * Favourites: cases a member starred to find them again (Explorer › Favoris). Starring is idempotent and does nothing else:
 * no purchase, no reminder. A starred case stays listed once it is off sale (`onSale: false`). Only the member sees them.
 */

/**
 * The case behind a slug, as long as its page can be seen (the same rule as `GET /api/cases/[slug]`: not a draft, and a
 * collection in review only by its creator).
 */
async function visibleCaseId(userId: string, slug: string) {
  const kase = await prisma.case.findUnique({ where: { slug }, select: { id: true, series: { select: { status: true, takenDownAt: true, creator: { select: { userId: true } } } } } });
  if (!kase || kase.series.status === "DRAFT" || kase.series.takenDownAt || hiddenInReview(kase.series.status, kase.series.creator.userId, userId)) throw new AppError("NOT_FOUND");
  return kase.id;
}

const countOf = (userId: string) => prisma.favourite.count({ where: { userId, case: { series: { status: { not: "DRAFT" }, takenDownAt: null } } } });

/** Stars a case. Starring it again keeps the first date. */
export async function addFavourite(userId: string, caseSlug: string) {
  const caseId = await visibleCaseId(userId, caseSlug);
  await prisma.favourite.createMany({ data: [{ userId, caseId }], skipDuplicates: true });
  return { favourite: true, count: await countOf(userId) };
}

/** Un-stars a case. Idempotent, and the same answer whatever the slug (unknown, draft or not starred): no oracle. */
export async function removeFavourite(userId: string, caseSlug: string) {
  await prisma.favourite.deleteMany({ where: { userId, case: { slug: caseSlug } } });
  return { favourite: false, count: await countOf(userId) };
}

/**
 * The member's favourites, starred last first, with the same card data as the search (500 at most), and `slugs`: every
 * starred case, so the stars are right even beyond the cards listed.
 */
export async function listFavourites(userId: string) {
  const [{ cases, total }, all] = await Promise.all([
    searchCatalog(userId, { favourites: true, sort: "recent" }),
    prisma.favourite.findMany({ where: { userId, case: { series: { status: { not: "DRAFT" } } } }, orderBy: [{ createdAt: "desc" }, { caseId: "asc" }], select: { case: { select: { slug: true } } } }),
  ]);
  return { cases, count: total.cases, slugs: all.map((f) => f.case.slug) };
}
