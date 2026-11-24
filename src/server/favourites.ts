import { prisma } from "./db";
import { AppError } from "./errors";
import { searchCatalog } from "./search";

/**
 * Favourites: cases a member starred to find them again (Explorer › Favoris). Starring is idempotent and does nothing else:
 * no purchase, no reminder. A starred case stays listed once it is off sale (`onSale: false`). Only the member sees them.
 */

/** The case behind a slug, as long as its page can be seen (the same rule as `GET /api/cases/[slug]`: not a draft). */
async function visibleCaseId(slug: string) {
  const kase = await prisma.case.findUnique({ where: { slug }, select: { id: true, series: { select: { status: true } } } });
  if (!kase || kase.series.status === "DRAFT") throw new AppError("NOT_FOUND");
  return kase.id;
}

const countOf = (userId: string) => prisma.favourite.count({ where: { userId, case: { series: { status: { not: "DRAFT" } } } } });

/** Stars a case. Starring it again keeps the first date. */
export async function addFavourite(userId: string, caseSlug: string) {
  const caseId = await visibleCaseId(caseSlug);
  await prisma.favourite.createMany({ data: [{ userId, caseId }], skipDuplicates: true });
  return { favourite: true, count: await countOf(userId) };
}

/** Un-stars a case (nothing happens if it was not starred). */
export async function removeFavourite(userId: string, caseSlug: string) {
  const kase = await prisma.case.findUnique({ where: { slug: caseSlug }, select: { id: true } });
  if (!kase) throw new AppError("NOT_FOUND");
  await prisma.favourite.deleteMany({ where: { userId, caseId: kase.id } });
  return { favourite: false, count: await countOf(userId) };
}

/** The member's favourites, starred last first, with the same card data as the search. */
export async function listFavourites(userId: string) {
  const { cases, total } = await searchCatalog(userId, { favourites: true, sort: "recent" });
  return { cases, count: total.cases };
}
