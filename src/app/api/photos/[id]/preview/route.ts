import { requireUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { isStoredKey, readImage } from "@/server/storage";
import { mayModerate } from "@/server/super-admin";
import { placeholderSvg } from "@/lib/placeholder-art";

/**
 * Teaser of a photo the creator marked as a preview: low resolution, bottom half blurred on the server.
 * Open to any signed-in member while the collection is on sale; the full photo is still only served to its owners.
 */
export const GET = handle(async (_req, ctx: RouteContext<"/api/photos/[id]/preview">) => {
  const { id } = await ctx.params;
  const user = await requireUser();
  const photo = await prisma.photo.findFirst({
    where: {
      id, isPreview: true, hiddenAt: null, pendingAt: null,
      series: mayModerate(user) ? {} : { OR: [{ status: "LIVE", creator: { active: true } }, { creator: { userId: user.id } }] },
    },
  });
  if (!photo) throw new AppError("NOT_FOUND");

  if (isStoredKey(photo.storageKey)) {
    return new Response(new Uint8Array(await readImage(photo.storageKey, "preview")), {
      headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", Vary: "Cookie" },
    });
  }
  // Seeded demo data has no stored image: the placeholder is already abstract art.
  return new Response(placeholderSvg(photo.number, photo.rarity === "LEGENDARY" || photo.isBonus), {
    headers: { "Content-Type": "image/svg+xml", "Cache-Control": "private, max-age=3600", Vary: "Cookie" },
  });
});
