import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { questBoard } from "@/server/quests";
import { mayModerate } from "@/server/super-admin";

/** The member's daily and weekly quests with their progress, beta level, rank and quest streak. Admins still see it while it's off. */
export const GET = handle(async () => {
  const user = await requireUser();
  if (!mayModerate(user)) { await requireFlag("betaScore"); await requireFlag("quests"); }
  return Response.json(await questBoard(user.id));
});
