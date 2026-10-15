import { requireSuperAdmin } from "@/server/auth";
import { searchRecipients } from "@/server/broadcasts";
import { handle } from "@/server/http";

/** Members that can be picked as recipients, by username or email (newest first without a query). */
export const GET = handle(async (req) => {
  await requireSuperAdmin();
  return Response.json({ users: await searchRecipients(new URL(req.url).searchParams.get("q") ?? "") });
});
