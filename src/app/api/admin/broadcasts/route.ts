import { after } from "next/server";
import { requireSuperAdmin } from "@/server/auth";
import { audienceCounts, broadcastBody, createBroadcast, deliverBroadcast, listBroadcasts } from "@/server/broadcasts";
import { handle } from "@/server/http";

/** History of the emails sent to members, and how many members each audience reaches. Super admin only. */
export const GET = handle(async () => {
  await requireSuperAdmin();
  const [broadcasts, counts] = await Promise.all([listBroadcasts(), audienceCounts()]);
  return Response.json({ broadcasts, counts });
});

/** Records the broadcast, answers with the recipient count, then sends the messages in the background. */
export const POST = handle(async (req) => {
  const admin = await requireSuperAdmin();
  const { broadcast, recipients } = await createBroadcast(admin.id, broadcastBody.parse(await req.json()));
  after(() => deliverBroadcast(broadcast.id, broadcast, recipients).catch((e) => console.error(`[broadcast ${broadcast.id}]`, e)));
  return Response.json({ id: broadcast.id, recipients: recipients.length });
});
