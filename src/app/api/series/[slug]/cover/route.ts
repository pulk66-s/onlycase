import { requireUser } from "@/server/auth";
import { coverResponse } from "@/server/cover-response";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { hiddenInReview } from "@/server/review-visibility";

/** Public cover of a collection (visible to signed-in members; a draft is only visible to its creator). */
export const GET = handle(async (_req, ctx: RouteContext<"/api/series/[slug]/cover">) => {
  const { slug } = await ctx.params;
  const user = await requireUser();
  const series = await prisma.series.findUnique({ where: { slug }, include: { creator: { select: { userId: true } } } });
  if (!series || (series.status === "DRAFT" && series.creator.userId !== user.id) || hiddenInReview(series.status, series.creator.userId, user)) {
    throw new AppError("NOT_FOUND");
  }
  return coverResponse(series, user);
});
