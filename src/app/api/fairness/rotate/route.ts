import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { rotateSeed } from "@/server/seeds";

/** Révèle la graine serveur actuelle (avec la vérification de ses tirages) et en crée une nouvelle. */
export const POST = handle(async () => {
  const user = await requireUser();
  return Response.json(await rotateSeed(user.id));
});
