import { z } from "zod";
import { requireUser } from "@/server/auth";
import { playMove } from "@/server/combat";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const index = z.number().int().min(0).max(4);
const body = z.union([
  z.object({ forfeit: z.literal(true) }),
  z.object({ ply: z.number().int().min(0).max(24), attacker: index, target: index }),
]);

/** One move (`ply`: moves already played), answered by the trainer in the same request; or `{ forfeit: true }`. */
export const POST = handle(async (req, ctx: RouteContext<"/api/combat/games/[id]">) => {
  await requireFlag("combat");
  const user = await requireUser();
  const { id } = await ctx.params;
  return Response.json(await playMove(user.id, id, body.parse(await readJson(req))));
});
