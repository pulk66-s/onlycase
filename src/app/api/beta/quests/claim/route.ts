import { z } from "zod";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { claimAllQuests, claimQuest, claimTreeQuest } from "@/server/quests";
import { rateLimit } from "@/server/ratelimit";
import { mayModerate } from "@/server/super-admin";
import { readJson } from "@/server/request-body";

const body = z.union([
  z.object({ period: z.enum(["daily", "weekly"]), key: z.string().regex(/^\w{1,32}$/) }),
  z.object({ tree: z.string().regex(/^\w{1,32}$/) }),
  z.object({ all: z.literal(true) }),
]);

/** Claims a finished quest of the day, the week or the tree (or all of them at once): its points join the beta score. Answers with the points added. */
export const POST = handle(async (req) => {
  const user = await requireUser();
  if (!mayModerate(user)) { await requireFlag("betaScore"); await requireFlag("quests"); }
  await rateLimit(`quest-claim:${user.id}`, 60, 60_000);
  const b = body.parse(await readJson(req));
  return Response.json("all" in b ? await claimAllQuests(user.id) : "tree" in b ? await claimTreeQuest(user.id, b.tree) : await claimQuest(user.id, b.period, b.key));
});
