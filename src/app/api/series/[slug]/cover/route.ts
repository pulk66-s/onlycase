import { requireUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { hiddenInReview } from "@/server/review-visibility";
import { isStoredKey, readImage } from "@/server/storage";
import { mayModerate } from "@/server/super-admin";

const hue = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);

/** Public cover of a collection (visible to signed-in members; a draft is only visible to its creator). */
export const GET = handle(async (_req, ctx: RouteContext<"/api/series/[slug]/cover">) => {
  const { slug } = await ctx.params;
  const user = await requireUser();
  const series = await prisma.series.findUnique({ where: { slug }, include: { creator: { select: { userId: true } } } });
  if (!series || (series.status === "DRAFT" && series.creator.userId !== user.id) || hiddenInReview(series.status, series.creator.userId, user)) {
    throw new AppError("NOT_FOUND");
  }

  // A suspended collection keeps its placeholder cover for everyone except its creator and moderators; one taken down in an
  // emergency (src/server/legal.ts), for everyone but the moderators.
  const coverVisible = mayModerate(user) || (!series.takenDownAt && (series.status !== "SUSPENDED" || series.creator.userId === user.id));
  if (coverVisible && series.coverKey && isStoredKey(series.coverKey)) {
    return new Response(new Uint8Array(await readImage(series.coverKey)), {
      headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" },
    });
  }
  const h = hue(series.slug);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h} 70% 60%)"/><stop offset="1" stop-color="hsl(${(h + 70) % 360} 60% 28%)"/></linearGradient></defs><rect width="600" height="400" fill="url(#g)"/><circle cx="440" cy="130" r="70" fill="#fff" opacity=".25"/></svg>`;
  return new Response(svg, { headers: { "Content-Type": "image/svg+xml", "Cache-Control": "private, max-age=300" } });
});
