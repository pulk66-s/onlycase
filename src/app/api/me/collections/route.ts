import { requireUser } from "@/server/auth";
import { getCollection } from "@/server/collection";
import { listMyCollections } from "@/server/creator";
import { handle } from "@/server/http";

/** My collections. With `?first=1`, also returns the details of the most recent one (one fewer round trip for the Collection tab). */
export const GET = handle(async (req) => {
  const user = await requireUser();
  const collections = await listMyCollections(user.id);
  const first = new URL(req.url).searchParams.get("first") === "1" && collections[0] ? await getCollection(user.id, collections[0].slug) : null;
  return Response.json({ collections, first });
});
