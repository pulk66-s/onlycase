import { z } from "zod";
import { requireSuperAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { prepareNewsletter } from "@/server/newsletter";
import { readJson } from "@/server/request-body";

const body = z.object({ which: z.enum(["previous", "current"]) });

/** Drafts the newsletter of the last full week or of the week under way now (without waiting for Monday), or adds the automatic items found since. */
export const POST = handle(async (req) => {
  await requireSuperAdmin();
  const n = await prepareNewsletter(body.parse(await readJson(req)).which);
  return Response.json({ week: n.week });
});
