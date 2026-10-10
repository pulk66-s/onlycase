import { requireUser } from "@/server/auth";
import { getStudio } from "@/server/creator";
import { handle } from "@/server/http";

/** Atelier du créateur : profil, collections, photos, tirages et ventes (creator = null si le mode créateur n'a jamais été activé). */
export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json(await getStudio(user.id));
});
