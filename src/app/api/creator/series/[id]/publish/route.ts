import { z } from "zod";
import { depictedSchema } from "@/lib/model-releases";
import { requireUser } from "@/server/auth";
import { publishSeries, withdrawSeries } from "@/server/creator";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

/** `depicted`: the people depicted, required while the `modelReleases` flag is on (ignored otherwise). */
const body = z.object({ attestRights: z.boolean(), depicted: depictedSchema.optional() });

export const POST = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/publish">) => {
  const user = await requireUser();
  const b = body.parse(await readJson(req));
  await publishSeries(user.id, (await ctx.params).id, b.attestRights, b.depicted);
  return Response.json({ ok: true });
});

/** Takes the collection back from review, to change it. */
export const DELETE = handle(async (_req, ctx: RouteContext<"/api/creator/series/[id]/publish">) => {
  const user = await requireUser();
  await withdrawSeries(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
