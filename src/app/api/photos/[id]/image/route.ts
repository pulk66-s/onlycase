import { placeholderSvg } from "@/lib/placeholder-art";
import { requireUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { contentTypeOf, isStoredKey, readImage } from "@/server/storage";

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
    // L'image d'une photo ne change jamais : cache navigateur privé (jamais partagé), il évite de tout retélécharger à chaque visite.
    const body = await readImage(photo.storageKey, size);
    const headers: Record<string, string> = {
      "Content-Type": contentTypeOf(photo.storageKey), "Cache-Control": "private, max-age=86400, immutable", "X-Content-Type-Options": "nosniff", Vary: "Cookie", "Accept-Ranges": "bytes",
    };
    // Videos need byte ranges (seeking, Safari playback).
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
    if (range && (range[1] || range[2])) {
      const total = body.length;
      const start = range[1] ? Number(range[1]) : Math.max(0, total - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), total - 1) : total - 1;
      if (start > end || start >= total) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
      return new Response(new Uint8Array(body.subarray(start, end + 1)), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${total}`, "Content-Length": String(end - start + 1) } });
    }
    return new Response(new Uint8Array(body), { headers: { ...headers, "Content-Length": String(body.length) } });
  }
  // Placeholder only: never cached, so the real image shows up as soon as it replaces it (e.g. after the demo media seed).
  return new Response(placeholderSvg(photo.number, photo.rarity === "LEGENDARY" || photo.isBonus), {
    headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-store", Vary: "Cookie" },
  });
});
