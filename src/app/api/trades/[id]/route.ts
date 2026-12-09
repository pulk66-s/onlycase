import { z } from "zod";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { acceptOffer, closeOffer } from "@/server/trades";
import { readJson } from "@/server/request-body";

const body = z.object({ action: z.enum(["accept", "decline", "cancel"]) });

/** Answers an offer: accept or decline (recipient), cancel (sender). */
export const POST = handle(async (req, ctx: RouteContext<"/api/trades/[id]">) => {
  await requireFlag("trading");
  const user = await requireUser();
  const { id } = await ctx.params;
  const { action } = body.parse(await readJson(req));
  if (action === "accept") return Response.json(await acceptOffer(user.id, id));
  await closeOffer(user.id, id, action);
  return Response.json({ ok: true });
});
