import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { reportInConversation } from "@/server/messages";
import { MAX_REPORT_DETAILS } from "@/server/message-safety";
import { readJson } from "@/server/request-body";

const body = z.object({
  reason: z.enum(["HARASSMENT", "SEXUAL_SOLICITATION", "THREAT", "SPAM", "MINOR", "OTHER"]),
  messageId: z.string().min(1).max(40).nullish(),
  details: z.string().max(MAX_REPORT_DETAILS).nullish(),
});

/** Reports one message of the other side, or the whole conversation when `messageId` is omitted. */
export const POST = handle(async (req, ctx: RouteContext<"/api/messages/[id]/report">) => {
  const user = await requireUser();
  return Response.json(await reportInConversation(user.id, (await ctx.params).id, body.parse(await readJson(req))));
});
