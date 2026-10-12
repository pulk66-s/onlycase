import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { listModerationLog } from "@/server/moderation";

export const GET = handle(async () => {
  await requireAdmin();
  return Response.json({ log: await listModerationLog() });
});
