import { z } from "zod";
import { requireUser } from "@/server/auth";
import { publishSeries } from "@/server/creator";
import { handle } from "@/server/http";

const body = z.object({ attestRights: z.boolean() });

export const POST = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/publish">) => {
  const user = await requireUser();
  await publishSeries(user.id, (await ctx.params).id, body.parse(await req.json()).attestRights);
  return Response.json({ ok: true });
});
