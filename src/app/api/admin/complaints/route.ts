import { requireAdmin } from "@/server/auth";
import { listComplaints } from "@/server/dsa";
import { handle } from "@/server/http";

/** `{ items }`: internal complaints against moderation decisions; `?view=done` for the decided ones. */
export const GET = handle(async (req) => {
  await requireAdmin();
  const view = new URL(req.url).searchParams.get("view") === "done" ? "done" : "open";
  return Response.json({ items: await listComplaints(view) });
});
