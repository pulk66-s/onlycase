import { pendingAccessCount } from "@/server/access-requests";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { listPendingSeries, listTakedowns, moderationCounts } from "@/server/moderation";
import { isSuperAdmin } from "@/server/super-admin";
import { pendingBudgetCount, testBudgetEnabled } from "@/server/test-budget";

export const GET = handle(async () => {
  const user = await requireAdmin();
  // Budget requests (TEST_BUDGET=1) are decided by the super admin only: other moderators don't see the tab.
  const budgets = testBudgetEnabled() && isSuperAdmin(user.email);
  const [counts, takedowns, pendingSeries, pendingAccess, pendingBudget] = await Promise.all([
    moderationCounts(), listTakedowns(), listPendingSeries(), pendingAccessCount(), budgets ? pendingBudgetCount() : null,
  ]);
  return Response.json({ counts: { ...counts, pendingAccess, pendingBudget }, takedowns, pendingSeries, budgets });
});
