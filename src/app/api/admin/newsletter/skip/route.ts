import { z } from "zod";
import { requireSuperAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { skipNewsletter } from "@/server/newsletter";
import { readJson } from "@/server/request-body";

const body = z.object({ week: z.string().max(10), undo: z.boolean().optional() });

/** Sets a week's draft aside without sending it, or (`undo`) brings a skipped one back. */
export const POST = handle(async (req) => {
  await requireSuperAdmin();
  const { week, undo } = body.parse(await readJson(req));
  await skipNewsletter(week, undo);
  return Response.json({ week });
});
