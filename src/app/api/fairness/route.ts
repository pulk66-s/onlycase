import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { getFairnessState } from "@/server/seeds";

export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json(await getFairnessState(user.id));
});
