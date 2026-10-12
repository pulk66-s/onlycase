import { placeholderSvg } from "@/lib/placeholder-art";
import { requireUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { isStoredKey, readImage } from "@/server/storage";

/**
 * Serves a photo only to its owner. A photo that hasn't been obtained is never sent.
 * TODO: replace with a redirect to a short-lived signed URL from private storage (photo.storageKey).
 */
export const GET = handle(async (req, ctx: RouteContext<"/api/photos/[id]/image">) => {
  const { id } = await ctx.params;
  const user = await requireUser();
  // Photo owner, or creator of the collection (preview in their studio).
  // Moderators can see any photo (including hidden ones); a photo taken down by moderation is served to nobody else.
  const photo = await prisma.photo.findFirst({
    where: user.role === "ADMIN"
      ? { id }
      : { id, hiddenAt: null, OR: [{ inventory: { some: { userId: user.id } } }, { series: { creator: { userId: user.id } } }] },
  });
  // Same response as "photo doesn't exist" so nothing is revealed.
  if (!photo) throw new AppError("NOT_FOUND");

  if (isStoredKey(photo.storageKey)) {
    const size = new URL(req.url).searchParams.get("size") === "thumb" ? "thumb" : "full";
    // A photo's image never changes: private browser cache (never shared), so it isn't downloaded again on every visit.
    return new Response(new Uint8Array(await readImage(photo.storageKey, size)), {
      headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=86400, immutable", "X-Content-Type-Options": "nosniff", Vary: "Cookie" },
    });
  }
  return new Response(placeholderSvg(photo.number, photo.rarity === "LEGENDARY" || photo.isBonus), {
    headers: { "Content-Type": "image/svg+xml", "Cache-Control": "private, max-age=86400", Vary: "Cookie" },
  });
});
