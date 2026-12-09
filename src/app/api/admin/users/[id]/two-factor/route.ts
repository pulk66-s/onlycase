import { requireSuperAdmin } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { resetTwoFactor } from "@/server/two-factor";

/**
 * The super admin resets a member's two-factor authentication (lost phone and recovery codes; flag twoFactor), journaled.
 * `reset`: whether the account had any (set up or being set up).
 */
export const DELETE = handle(async (_req, ctx: RouteContext<"/api/admin/users/[id]/two-factor">) => {
  await requireFlag("twoFactor");
  const admin = await requireSuperAdmin();
  const { id } = await ctx.params;
  return Response.json({ reset: await resetTwoFactor(admin.id, id) });
});
