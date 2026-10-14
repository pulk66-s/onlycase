import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { recommendCases } from "@/server/recommendations";

/** Drops suggested to the signed-in user, each with the reason it was picked. */
export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json({ recommendations: await recommendCases(user.id) });
});
