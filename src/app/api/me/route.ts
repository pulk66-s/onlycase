import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { getProfile } from "@/server/profile";

export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json(await getProfile(user.id));
});
