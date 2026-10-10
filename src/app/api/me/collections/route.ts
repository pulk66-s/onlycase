import { requireUser } from "@/server/auth";
import { listMyCollections } from "@/server/creator";
import { handle } from "@/server/http";

export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json({ collections: await listMyCollections(user.id) });
});
