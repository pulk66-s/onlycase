import { z } from "zod";
import { requireUser } from "@/server/auth";
import { FEEDBACK_KINDS, listMyFeedback, MAX_FEEDBACK, sendFeedback } from "@/server/beta";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";

const body = z.object({ kind: z.enum(FEEDBACK_KINDS), message: z.string().max(MAX_FEEDBACK), page: z.string().max(200).nullish() });

/** A member reports a problem or suggests an idea. The browser is recorded to help reproduce a bug. */
export const POST = handle(async (req) => {
  await requireFlag("feedback");
  const user = await requireUser();
  await rateLimit(`feedback:${user.id}`, 20, 3_600_000);
  await sendFeedback(user.id, { ...body.parse(await readJson(req)), userAgent: req.headers.get("user-agent") });
  return Response.json({ ok: true });
});

/** The member's own reports: handled or not, and the beta points each one earned. */
export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json({ feedback: await listMyFeedback(user.id) });
});
