import { requireUser } from "@/server/auth";
import { getStudio } from "@/server/creator";
import { handle } from "@/server/http";

/** Creator studio: profile, collections, photos, draws and sales (creator = null if creator mode was never enabled). */
export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json(await getStudio(user.id));
});
