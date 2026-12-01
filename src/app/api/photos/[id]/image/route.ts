import { placeholderSvg } from "@/lib/placeholder-art";
import { requireUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { checkMediaSignature } from "@/server/media-url";
import { contentTypeOf, isStoredKey, readImage, readImageRange, storedSize } from "@/server/storage";
import { mayModerate } from "@/server/super-admin";

/** Most bytes sent for an open-ended range request. */
const RANGE_CHUNK = 1024 * 1024;

/**
 * Serves a photo only to its owner. A photo that hasn't been obtained is never sent.
 * Checks, in order: session (401); while the `privateMedia` flag is on, the URL's signature (403: expired, tampered, made for
 * another account, or missing after the grace period — see src/server/media-url.ts); then the right to see the photo (404, the
 * same answer as "doesn't exist"). The signature is checked before the database is read, so a 403 says nothing about the photo.
 */
export const GET = handle(async (req, ctx: RouteContext<"/api/photos/[id]/image">) => {
  const { id } = await ctx.params;
  const user = await requireUser();
  const url = new URL(req.url);
  const size = url.searchParams.get("size") === "thumb" ? "thumb" : "full";
  const cacheControl = await checkMediaSignature(url, id, size, user.id);
  // Photo owner, or creator of the collection (preview in their studio).
  // Moderators can see any photo (including hidden ones); a photo taken down by moderation is served to nobody else.
  const photo = await prisma.photo.findFirst({
    where: mayModerate(user)
      ? { id }
      : { id, hiddenAt: null, OR: [{ inventory: { some: { userId: user.id } } }, { series: { creator: { userId: user.id } } }] },
  });
  // Same response as "photo doesn't exist" so nothing is revealed.
  if (!photo) throw new AppError("NOT_FOUND");

  if (isStoredKey(photo.storageKey)) {
    // Private browser cache only (never shared): a day while URLs are plain, at most what is left of a signed URL's validity.
    const headers: Record<string, string> = {
      "Content-Type": contentTypeOf(photo.storageKey), "Cache-Control": cacheControl, "X-Content-Type-Options": "nosniff", Vary: "Cookie", "Accept-Ranges": "bytes",
    };
    // Videos need byte ranges (seeking, Safari playback).
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
    // Only the requested slice is read from disk (a video can weigh 50 MB, and players send many small range requests).
    if (size === "full" && range && (range[1] || range[2])) {
      const total = await storedSize(photo.storageKey);
      const start = range[1] ? Number(range[1]) : Math.max(0, total - Number(range[2]));
      // An open-ended range ("bytes=0-") gets one chunk: the player asks for the rest as it needs it.
      const end = range[1] && range[2] ? Math.min(Number(range[2]), total - 1) : range[1] ? Math.min(start + RANGE_CHUNK - 1, total - 1) : total - 1;
      if (start > end || start >= total) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
      const slice = await readImageRange(photo.storageKey, start, end);
      return new Response(new Uint8Array(slice), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${start + slice.length - 1}/${total}`, "Content-Length": String(slice.length) } });
    }
    const body = await readImage(photo.storageKey, size);
    return new Response(new Uint8Array(body), { headers: { ...headers, "Content-Length": String(body.length) } });
  }
  // Placeholder only: never cached, so the real image shows up as soon as it replaces it (e.g. after the demo media seed).
  return new Response(placeholderSvg(photo.number, photo.rarity === "LEGENDARY" || photo.isBonus), {
    headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-store", Vary: "Cookie" },
  });
});
