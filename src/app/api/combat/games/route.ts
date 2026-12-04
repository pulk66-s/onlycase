import { z } from "zod";
import { requireUser } from "@/server/auth";
import { startGame } from "@/server/combat";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const body = z.object({ trainer: z.number().int().min(1).max(3), deck: z.array(z.string().min(3).max(60)).length(5) });

/** Starts a game against a trainer with 5 cards (`p:<photoId>` or `t:<training key>`). A game left in progress is given up. */
export const POST = handle(async (req) => {
  await requireFlag("combat");
  const user = await requireUser();
  return Response.json(await startGame(user.id, body.parse(await readJson(req))));
});
