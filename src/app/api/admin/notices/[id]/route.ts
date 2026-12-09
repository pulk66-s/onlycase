import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { decideOnNotice, DECISION_GROUNDS, DSA_DECISIONS, MAX_CLAUSE, MAX_FACTS } from "@/server/dsa";
import { readJson } from "@/server/request-body";
import { handle } from "@/server/http";
import { MAX_NOTE } from "@/server/moderation";

const body = z.object({
  decision: z.enum(DSA_DECISIONS),
  ground: z.enum(DECISION_GROUNDS).nullish(),
  clause: z.string().max(MAX_CLAUSE).nullish(),
  facts: z.string().max(MAX_FACTS).nullish(),
  note: z.string().max(MAX_NOTE).nullish(),
});

/** Decides on a notice; an action e-mails the statement of reasons to the person affected, and the notifier is told. */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/notices/[id]">) => {
  const admin = await requireAdmin();
  await decideOnNotice(admin.id, (await ctx.params).id, body.parse(await readJson(req)));
  return Response.json({ ok: true });
});
