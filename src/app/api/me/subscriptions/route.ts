import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { listMySubscriptions } from "@/server/subscriptions";

/** The member's subscriptions: status, next renewal and cases left to open. */
export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json({ subscriptions: await listMySubscriptions(user.id) });
});
