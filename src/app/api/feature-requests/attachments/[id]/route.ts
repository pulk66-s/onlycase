import { requireUser } from "@/server/auth";
import { attachmentFor } from "@/server/feature-requests";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { readAttachment } from "@/server/storage";
import { mayModerate } from "@/server/super-admin";

/** A file sent with a feature request. Images are shown inline; a zip is always downloaded, never rendered. */
export const GET = handle(async (_req, ctx: RouteContext<"/api/feature-requests/attachments/[id]">) => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  const a = await attachmentFor(user, (await ctx.params).id);
  const ascii = a.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new Response(new Uint8Array(await readAttachment(a.storageKey)), {
    headers: {
      "Content-Type": a.image ? "image/webp" : "application/zip",
      "Content-Disposition": a.image ? "inline" : `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(a.name)}`,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      Vary: "Cookie",
    },
  });
});
