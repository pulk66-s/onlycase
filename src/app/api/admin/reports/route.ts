import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { listReportQueue } from "@/server/moderation";

export const GET = handle(async (req) => {
  const user = await requireAdmin();
  const view = new URL(req.url).searchParams.get("view") === "done" ? "done" : "open";
  return Response.json({ items: await listReportQueue(view, user.id) });
});
