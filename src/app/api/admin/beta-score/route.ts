import { requireAdmin } from "@/server/auth";
import { adminBetaLeaderboard } from "@/server/beta-score";
import { handle } from "@/server/http";

/** Every member with beta points, with what their score is made of. */
export const GET = handle(async () => {
  await requireAdmin();
  return Response.json({ members: await adminBetaLeaderboard() });
});
