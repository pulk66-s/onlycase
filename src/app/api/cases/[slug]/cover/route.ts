import { requireUser } from "@/server/auth";
import { coverResponse } from "@/server/cover-response";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { isEnabled } from "@/server/flags";
import { handle } from "@/server/http";
import { hiddenInReview } from "@/server/review-visibility";

/**
 * Image of a drop (flag `caseCovers`): the drop's own image, or its collection's cover when it has none or while the flag is
 * off. Same visibility as the collection's cover (a draft only for its creator, a collection in review for its creator and the
 * moderators, the placeholder while suspended or taken down).
 */
export const GET = handle(async (_req, ctx: RouteContext<"/api/cases/[slug]/cover">) => {
  const { slug } = await ctx.params;
  const user = await requireUser();
  const kase = await prisma.case.findUnique({ where: { slug }, select: { coverKey: true, series: { include: { creator: { select: { userId: true } } } } } });
  const series = kase?.series;
  if (!kase || !series || (series.status === "DRAFT" && series.creator.userId !== user.id) || hiddenInReview(series.status, series.creator.userId, user)) {
    throw new AppError("NOT_FOUND");
  }
  return coverResponse(series, user, (kase.coverKey && (await isEnabled("caseCovers")) ? kase.coverKey : series.coverKey));
});
