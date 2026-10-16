import { requireUser } from "@/server/auth";
import { betaScoreboard } from "@/server/beta-score";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { mayModerate } from "@/server/super-admin";

/** The member's beta score and rank, what earned it, and the leaderboard. Admins still see it while the feature is off. */
export const GET = handle(async () => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("betaScore");
  return Response.json(await betaScoreboard(user.id));
});
