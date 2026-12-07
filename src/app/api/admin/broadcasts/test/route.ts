import { requireSuperAdmin } from "@/server/auth";
import { broadcastBody, sendBroadcastTest } from "@/server/broadcasts";
import { handle } from "@/server/http";
import { BROADCAST_BODY_MAX_BYTES, readJson } from "@/server/request-body";

/** Sends the draft to the super admin's own address, to check how it looks. */
export const POST = handle(async (req) => {
  const admin = await requireSuperAdmin();
  await sendBroadcastTest(admin, broadcastBody.parse(await readJson(req, BROADCAST_BODY_MAX_BYTES)));
  return Response.json({ to: admin.email });
});
