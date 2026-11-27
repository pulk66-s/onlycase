import { z } from "zod";
import { authenticateBearer } from "@/server/api-tokens";
import { requireAdmin } from "@/server/auth";
import { feedbackFeed, listFeedback } from "@/server/beta";
import { clientOf } from "@/server/connection-log";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";

const status = z.enum(["OPEN", "RESOLVED"]);
const since = z.coerce.date();

/**
 * Feedback sent by members (`?status=OPEN` by default), for the moderation panel. With `Authorization: Bearer oc_pat_…`
 * (admin:read) and `?since=<ISO date>`: the feed an outside tool polls (see feedbackFeed); the session cookie is not used then.
 */
export const GET = handle(async (req) => {
  const params = new URL(req.url).searchParams, authorization = req.headers.get("authorization");
  if (authorization) {
    const caller = await authenticateBearer(authorization, clientOf(req));
    await rateLimit(`feedback-feed:${caller.tokenId}`, 60, 60_000);
    // `items`, the shape my_world's poller reads (packages/api/modules/feedback/sync_onlycase_feedback.rs).
    return Response.json({ items: await feedbackFeed(caller, since.parse(params.get("since") ?? 0)) });
  }
  await requireAdmin();
  return Response.json({ feedback: await listFeedback(status.parse(params.get("status") ?? "OPEN")) });
});
