import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { listMyStreaks } from "@/server/streaks";

/** The member's streaks with creators, and the streak rewards they still have to open. */
export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json(await listMyStreaks(user.id));
});
