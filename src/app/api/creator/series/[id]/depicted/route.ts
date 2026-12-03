import { z } from "zod";
import { depictedSchema } from "@/lib/model-releases";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { attestDepicted } from "@/server/model-releases";
import { readJson } from "@/server/request-body";

const body = z.object({ depicted: depictedSchema });

/** Replaces the list of the people depicted in a collection, attested again (flag `modelReleases`). */
export const PUT = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/depicted">) => {
  const user = await requireUser();
  await attestDepicted(user.id, (await ctx.params).id, body.parse(await readJson(req)).depicted);
  return Response.json({ ok: true });
});
