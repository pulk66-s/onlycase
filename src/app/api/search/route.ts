import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { limitSearch, parseSearchParams, searchCatalog } from "@/server/search";

/**
 * Explorer search: `?q=&type=all|creators|series|cases&minCents=&maxCents=&new=1&collection=started|not_started|complete
 * &subscribed=1&craftable=1&sort=relevance|newest|price_asc|price_desc|name|recent&favourites=1` (see src/server/search.ts).
 */
export const GET = handle(async (req) => {
  const user = await requireUser();
  await limitSearch(user.id);
  return Response.json(await searchCatalog(user.id, parseSearchParams(new URL(req.url).searchParams)));
});
