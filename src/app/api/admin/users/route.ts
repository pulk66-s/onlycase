import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { searchUsers } from "@/server/moderation";

/** Search by username or email; without a query, the banned accounts. */
export const GET = handle(async (req) => {
  await requireAdmin();
  return Response.json({ users: await searchUsers(new URL(req.url).searchParams.get("q") ?? "") });
});
