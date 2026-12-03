import { z } from "zod";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { createOffer, listTrades, MAX_PER_SIDE } from "@/server/trades";
import { readJson } from "@/server/request-body";

/** My trading page: opt-in state, offers received and sent, history. */
export const GET = handle(async () => {
  await requireFlag("trading");
  const user = await requireUser();
  return Response.json(await listTrades(user.id));
});

const ids = z.array(z.string().min(1).max(40)).max(MAX_PER_SIDE);
const body = z.object({ to: z.string().min(1).max(40), give: ids, take: ids });

/** Sends an offer: my spare copies `give` for the other member's spare copies `take`. */
export const POST = handle(async (req) => {
  await requireFlag("trading");
  const user = await requireUser();
  return Response.json(await createOffer(user.id, body.parse(await readJson(req))));
});
