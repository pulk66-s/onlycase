import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { MAX_REPORT_DETAILS, REPORT_REASONS, reportPhoto } from "@/server/moderation";
import { readJson } from "@/server/request-body";

const body = z.object({ reason: z.enum(REPORT_REASONS), details: z.string().max(MAX_REPORT_DETAILS).nullish() });

/** A member reports a photo they own. */
export const POST = handle(async (req, ctx: RouteContext<"/api/photos/[id]/report">) => {
  const user = await requireUser();
  return Response.json(await reportPhoto(user.id, (await ctx.params).id, body.parse(await readJson(req))));
});
