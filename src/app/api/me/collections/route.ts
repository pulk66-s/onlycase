import { requireUser } from "@/server/auth";
import { getCollection } from "@/server/collection";
import { listMyCollections } from "@/server/creator";
import { handle } from "@/server/http";

/** Mes collections. Avec `?first=1`, renvoie aussi le détail de la plus récente (un aller-retour de moins pour l'onglet Collection). */
export const GET = handle(async (req) => {
  const user = await requireUser();
  const collections = await listMyCollections(user.id);
  const first = new URL(req.url).searchParams.get("first") === "1" && collections[0] ? await getCollection(user.id, collections[0].slug) : null;
  return Response.json({ collections, first });
});
