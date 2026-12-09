import { requireAdmin } from "@/server/auth";
import { parsePeriod, transparencyReport } from "@/server/dsa-transparency";
import { handle } from "@/server/http";

/** DSA transparency report (art. 15 and 24), counts and durations only: `?from=YYYY-MM-DD&to=YYYY-MM-DD` (both included, UTC), the previous calendar year by default. */
export const GET = handle(async (req) => {
  await requireAdmin();
  const q = new URL(req.url).searchParams;
  return Response.json(await transparencyReport(parsePeriod(q.get("from"), q.get("to"))), { headers: { "Cache-Control": "no-store" } });
});
