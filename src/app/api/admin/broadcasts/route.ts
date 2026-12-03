import { after } from "next/server";
import { requireSuperAdmin } from "@/server/auth";
import { audienceCounts, broadcastBody, createBroadcast, deliverBroadcast, listBroadcasts } from "@/server/broadcasts";
import { handle } from "@/server/http";
import { BROADCAST_BODY_MAX_BYTES, readJson } from "@/server/request-body";

/** History of the emails sent to members, and how many members each audience reaches. Super admin only. */
export const GET = handle(async () => {
  await requireSuperAdmin();
  const [broadcasts, counts] = await Promise.all([listBroadcasts(), audienceCounts()]);
  return Response.json({ broadcasts, counts });
});

/** Records the broadcast, answers with the recipient count, then sends the messages in the background. */
export const POST = handle(async (req) => {
  const admin = await requireSuperAdmin();
  const { broadcast, recipients } = await createBroadcast(admin.id, broadcastBody.parse(await readJson(req, BROADCAST_BODY_MAX_BYTES)));
  after(() => deliverBroadcast(broadcast.id).catch((e) => console.error(`[broadcast ${broadcast.id}]`, e)));
  return Response.json({ id: broadcast.id, recipients: recipients.length });
});
