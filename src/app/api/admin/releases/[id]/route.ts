import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { openRelease } from "@/server/model-releases";
import { readJson } from "@/server/request-body";

const body = z.object({ reason: z.string().max(1000) });

/**
 * Moderators: opens a model release, with a reason (POST, so the reason never lands in a URL or an access log). The access is
 * journaled before the file is decrypted in memory; the response is a download that nothing may cache or sniff.
 */
export const POST = handle(async (req, ctx: RouteContext<"/api/admin/releases/[id]">) => {
  const admin = await requireAdmin();
  const { body: file, mimeType, filename } = await openRelease(admin.id, (await ctx.params).id, body.parse(await readJson(req)).reason);
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": mimeType,
      "Content-Length": String(file.length),
      "Content-Disposition": `attachment; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
});
