import { requireAdmin } from "@/server/auth";
import { betaCounts } from "@/server/beta";
import { handle } from "@/server/http";
import { listPendingSeries, listTakedowns, moderationCounts } from "@/server/moderation";

export const GET = handle(async () => {
  await requireAdmin();
  const [counts, beta, takedowns, pendingSeries] = await Promise.all([moderationCounts(), betaCounts(), listTakedowns(), listPendingSeries()]);
  return Response.json({ counts: { ...counts, ...beta }, takedowns, pendingSeries });
});
