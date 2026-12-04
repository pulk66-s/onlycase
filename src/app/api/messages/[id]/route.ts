import { z } from "zod";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { getConversation, sendMessage } from "@/server/messages";
import { readJson } from "@/server/request-body";

export const GET = handle(async (_req, ctx: RouteContext<"/api/messages/[id]">) => {
  const user = await requireUser();
  return Response.json(await getConversation(user.id, (await ctx.params).id));
});

const body = z.object({ body: z.string() });

export const POST = handle(async (req, ctx: RouteContext<"/api/messages/[id]">) => {
  await requireFlag("messaging");
  const user = await requireUser();
  return Response.json(await sendMessage(user.id, (await ctx.params).id, body.parse(await readJson(req)).body));
});
