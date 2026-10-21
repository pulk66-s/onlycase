import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { listSeriesReportQueue } from "@/server/moderation";

export const GET = handle(async (req) => {
  await requireAdmin();
  const view = new URL(req.url).searchParams.get("view") === "done" ? "done" : "open";
  return Response.json({ items: await listSeriesReportQueue(view) });
});
