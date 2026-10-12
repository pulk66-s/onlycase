import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { unreadCount } from "@/server/messages";

export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json({ unread: await unreadCount(user.id) });
});
