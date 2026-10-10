import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { getHistory } from "@/server/profile";

export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json({ openings: await getHistory(user.id) });
});
