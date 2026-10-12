import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { rotateSeed } from "@/server/seeds";

/** Reveals the current server seed (with verification of its draws) and creates a new one. */
export const POST = handle(async () => {
  const user = await requireUser();
  return Response.json(await rotateSeed(user.id));
});
