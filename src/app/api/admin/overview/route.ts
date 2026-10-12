import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { listTakedowns, moderationCounts } from "@/server/moderation";

export const GET = handle(async () => {
  await requireAdmin();
  const [counts, takedowns] = await Promise.all([moderationCounts(), listTakedowns()]);
  return Response.json({ counts, takedowns });
});
