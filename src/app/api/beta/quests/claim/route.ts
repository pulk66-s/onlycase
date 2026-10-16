import { z } from "zod";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { claimAllQuests, claimQuest } from "@/server/quests";
import { rateLimit } from "@/server/ratelimit";
import { mayModerate } from "@/server/super-admin";

const body = z.union([
  z.object({ period: z.enum(["daily", "weekly"]), key: z.string().regex(/^\w{1,32}$/) }),
  z.object({ all: z.literal(true) }),
]);

/** Claims a finished quest (or all of them at once): its points join the beta score. Answers with the points added. */
export const POST = handle(async (req) => {
  const user = await requireUser();
  if (!mayModerate(user)) { await requireFlag("betaScore"); await requireFlag("quests"); }
  await rateLimit(`quest-claim:${user.id}`, 60, 60_000);
  const b = body.parse(await req.json());
  return Response.json("all" in b ? await claimAllQuests(user.id) : await claimQuest(user.id, b.period, b.key));
});
