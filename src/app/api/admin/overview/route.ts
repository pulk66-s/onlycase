import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { listPendingSeries, listTakedowns, moderationCounts } from "@/server/moderation";

export const GET = handle(async () => {
  await requireAdmin();
  const [counts, takedowns, pendingSeries] = await Promise.all([moderationCounts(), listTakedowns(), listPendingSeries()]);
  return Response.json({ counts, takedowns, pendingSeries });
});
