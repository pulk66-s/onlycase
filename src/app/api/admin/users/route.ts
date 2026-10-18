import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { searchUsers } from "@/server/moderation";

/** Every account, newest first (?q=username or email, ?banned=1 for the banned ones only, ?skip=n for the next page). */
export const GET = handle(async (req) => {
  await requireAdmin();
  const p = new URL(req.url).searchParams;
  return Response.json(await searchUsers(p.get("q") ?? "", { banned: p.get("banned") === "1", skip: Number(p.get("skip")) || 0 }));
});
