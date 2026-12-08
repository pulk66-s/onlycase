import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { MAX_FACTS } from "@/server/dsa";
import { handle } from "@/server/http";
import { decideOnMessageReport } from "@/server/message-safety";
import { MAX_NOTE } from "@/server/moderation";
import { readJson } from "@/server/request-body";

const body = z.object({ decision: z.enum(["dismiss", "resolve", "ban_user"]), note: z.string().max(MAX_NOTE).nullish(), facts: z.string().max(MAX_FACTS).nullish() });

/** Settles a message report. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/message-reports/[id]">) => {
  const admin = await requireAdmin();
  const b = body.parse(await readJson(req));
  await decideOnMessageReport(admin.id, (await ctx.params).id, b.decision, b.note, b.facts);
  return Response.json({ ok: true });
});
