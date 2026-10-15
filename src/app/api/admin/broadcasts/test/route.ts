import { requireSuperAdmin } from "@/server/auth";
import { broadcastBody, sendBroadcastTest } from "@/server/broadcasts";
import { handle } from "@/server/http";

/** Sends the draft to the super admin's own address, to check how it looks. */
export const POST = handle(async (req) => {
  const admin = await requireSuperAdmin();
  await sendBroadcastTest(admin, broadcastBody.parse(await req.json()));
  return Response.json({ to: admin.email });
});
