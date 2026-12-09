import { z } from "zod";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { listConversations, openConversation } from "@/server/messages";
import { readJson } from "@/server/request-body";

export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json({ conversations: await listConversations(user.id) });
});

const body = z.object({ creator: z.string().min(1).max(40) });

/** Starts (or finds) the conversation with a creator. */
export const POST = handle(async (req) => {
  await requireFlag("messaging");
  const user = await requireUser();
  return Response.json(await openConversation(user.id, body.parse(await readJson(req)).creator));
});
