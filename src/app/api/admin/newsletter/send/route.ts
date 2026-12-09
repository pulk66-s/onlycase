import { after } from "next/server";
import { z } from "zod";
import { requireSuperAdmin } from "@/server/auth";
import { deliverBroadcast } from "@/server/broadcasts";
import { handle } from "@/server/http";
import { sendNewsletter } from "@/server/newsletter";
import { readJson } from "@/server/request-body";

const body = z.object({ week: z.string().max(10), updatedAt: z.coerce.date() });

/** Sends the newsletter as saved to the members (flag `newsletter`): answers with the recipient count, then delivers in the background. */
export const POST = handle(async (req) => {
  const admin = await requireSuperAdmin();
  const { week, updatedAt } = body.parse(await readJson(req));
  const { broadcastId, recipients } = await sendNewsletter(admin.id, week, updatedAt);
  after(() => deliverBroadcast(broadcastId).catch((e) => console.error(`[broadcast ${broadcastId}]`, e)));
  return Response.json({ id: broadcastId, recipients });
});
