import { requireUser } from "@/server/auth";
import { getCombat } from "@/server/combat";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";

/** The combat screen: may I play, my progress and badges, the trainers, my cards usable in combat, my game in progress. */
export const GET = handle(async () => {
  await requireFlag("combat");
  const user = await requireUser();
  return Response.json(await getCombat(user.id));
});
