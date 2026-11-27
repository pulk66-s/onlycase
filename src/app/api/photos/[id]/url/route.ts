import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { freshMediaUrl } from "@/server/media-url";

/**
 * `{ url }`: a fresh URL of the photo (`?size=thumb` for the thumbnail) for the signed-in member, signed while `privateMedia` is
 * on. Used by the page when a signed URL it shows has expired (src/components/media-recovery.tsx). It gives no access by
 * itself: the image route still checks the session and the right to see the photo.
 */
export const GET = handle(async (req, ctx: RouteContext<"/api/photos/[id]/url">) => {
  const { id } = await ctx.params;
  const user = await requireUser();
  const size = new URL(req.url).searchParams.get("size") === "thumb" ? "thumb" : "full";
  return Response.json({ url: await freshMediaUrl(id, size, user.id) }, { headers: { "Cache-Control": "no-store" } });
});
