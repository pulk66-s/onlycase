import { creatorDashboard } from "@/server/creator-dashboard";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";

/** Sales dashboard of the signed-in creator (30 days, compared with the 30 before). */
export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json(await creatorDashboard(user.id));
});
