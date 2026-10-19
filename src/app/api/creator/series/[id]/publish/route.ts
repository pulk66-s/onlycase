import { z } from "zod";
import { requireUser } from "@/server/auth";
import { publishSeries, withdrawSeries } from "@/server/creator";
import { handle } from "@/server/http";

const body = z.object({ attestRights: z.boolean() });

export const POST = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/publish">) => {
  const user = await requireUser();
  await publishSeries(user.id, (await ctx.params).id, body.parse(await req.json()).attestRights);
  return Response.json({ ok: true });
});

/** Takes the collection back from review, to change it. */
export const DELETE = handle(async (_req, ctx: RouteContext<"/api/creator/series/[id]/publish">) => {
  const user = await requireUser();
  await withdrawSeries(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
