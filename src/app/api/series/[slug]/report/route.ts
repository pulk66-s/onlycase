import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { MAX_REPORT_DETAILS, REPORT_REASONS, reportSeries } from "@/server/moderation";
import { readJson } from "@/server/request-body";

const body = z.object({ reason: z.enum(REPORT_REASONS), details: z.string().max(MAX_REPORT_DETAILS).nullish() });

/** A member reports a whole collection, owned or not. */
export const POST = handle(async (req, ctx: RouteContext<"/api/series/[slug]/report">) => {
  const user = await requireUser();
  return Response.json(await reportSeries(user.id, (await ctx.params).slug, body.parse(await readJson(req))));
});
