import { requireAdmin } from "@/server/auth";
import { listNotices } from "@/server/dsa";
import { handle } from "@/server/http";

/** `{ items }`: notices of illegal content; `?view=done` for the decided ones, anything else is the open queue. */
export const GET = handle(async (req) => {
  await requireAdmin();
  const view = new URL(req.url).searchParams.get("view") === "done" ? "done" : "open";
  return Response.json({ items: await listNotices(view) });
});
