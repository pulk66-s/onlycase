import { placeholderSvg } from "@/lib/placeholder-art";
import { requireUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { isStoredKey, readImage } from "@/server/storage";

/**
 * Sert une photo uniquement à son propriétaire. Une photo non obtenue n'est jamais envoyée.
 * TODO: remplacer par une redirection vers une URL signée courte du stockage privé (photo.storageKey).
 */
export const GET = handle(async (_req, ctx: RouteContext<"/api/photos/[id]/image">) => {
  const { id } = await ctx.params;
  const user = await requireUser();
  // Propriétaire de la photo, ou créateur de la collection (aperçu dans son atelier).
  const photo = await prisma.photo.findFirst({
    where: { id, OR: [{ inventory: { some: { userId: user.id } } }, { series: { creator: { userId: user.id } } }] },
  });
  // Même réponse que « photo inexistante » pour ne rien révéler.
  if (!photo) throw new AppError("NOT_FOUND");

  if (isStoredKey(photo.storageKey)) {
    return new Response(new Uint8Array(await readImage(photo.storageKey)), {
      headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
    });
  }
  return new Response(placeholderSvg(photo.number, photo.rarity === "LEGENDARY" || photo.isBonus), {
    headers: { "Content-Type": "image/svg+xml", "Cache-Control": "private, no-store" },
  });
});
