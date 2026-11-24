import { requireUser } from "@/server/auth";
import { listFavourites } from "@/server/favourites";
import { handle } from "@/server/http";

/** My favourite cases, starred last first (those no longer on sale included, `onSale: false`). */
export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json(await listFavourites(user.id));
});
