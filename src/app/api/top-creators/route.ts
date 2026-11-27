import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { getTopCreators, parseTopParams } from "@/server/top-creators";

/**
 * « Top créateurs »: `?tab=collected|liked|new&period=7d|30d|all` (defaults: collected, 30d). Signed-in members only; read
 * from the in-memory rankings (src/server/top-creators.ts), computed again every day at 6 h (Paris).
 */
export const GET = handle(async (req) => {
  await requireUser();
  const { tab, period } = parseTopParams(new URL(req.url).searchParams);
  return Response.json(await getTopCreators(tab, period));
});
