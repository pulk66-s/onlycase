import { requireUser } from "@/server/auth";
import { addFavourite, removeFavourite } from "@/server/favourites";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";

/** Stars a case (idempotent). Returns `{ favourite, count }`. */
export const PUT = handle(async (_req, ctx: RouteContext<"/api/me/favourites/[slug]">) => {
  const user = await requireUser();
  await rateLimit(`favourite:${user.id}`, 300, 3_600_000);
  return Response.json(await addFavourite(user.id, (await ctx.params).slug));
});

/** Un-stars a case (idempotent). Returns `{ favourite, count }`. */
export const DELETE = handle(async (_req, ctx: RouteContext<"/api/me/favourites/[slug]">) => {
  const user = await requireUser();
  await rateLimit(`favourite:${user.id}`, 300, 3_600_000);
  return Response.json(await removeFavourite(user.id, (await ctx.params).slug));
});
