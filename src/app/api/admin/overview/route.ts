import { pendingAccessCount } from "@/server/access-requests";
import { requireAdmin } from "@/server/auth";
import { betaCounts } from "@/server/beta";
import { dsaCounts } from "@/server/dsa";
import { handle } from "@/server/http";
import { listPendingPhotos, listPendingSeries, listTakedowns, moderationCounts } from "@/server/moderation";
import { isSuperAdmin } from "@/server/super-admin";
import { pendingBudgetCount, testBudgetEnabled } from "@/server/test-budget";

export const GET = handle(async () => {
  const user = await requireAdmin();
  // Budget requests (TEST_BUDGET=1) are decided by the super admin only: other moderators don't see the tab.
  const superAdmin = isSuperAdmin(user.email);
  const budgets = testBudgetEnabled() && superAdmin;
  const [counts, dsa, beta, takedowns, pendingSeries, pendingPhotos, pendingAccess, pendingBudget] = await Promise.all([
    moderationCounts(), dsaCounts(), betaCounts(), listTakedowns(user.id), listPendingSeries(user.id), listPendingPhotos(user.id), pendingAccessCount(), budgets ? pendingBudgetCount() : null,
  ]);
  return Response.json({ counts: { ...counts, ...dsa, ...beta, pendingAccess, pendingBudget }, takedowns, pendingSeries, pendingPhotos, budgets, superAdmin });
});
