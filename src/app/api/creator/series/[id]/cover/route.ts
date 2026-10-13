import { requireUser } from "@/server/auth";
import { setCover } from "@/server/creator";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";

export const POST = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/cover">) => {
  const user = await requireUser();
  await rateLimit(`upload:${user.id}`, 120, 3_600_000);
  const file = (await req.formData()).get("file");
  if (!(file instanceof File)) throw new AppError("INVALID_IMAGE", "No file received.");
  await setCover(user.id, (await ctx.params).id, Buffer.from(await file.arrayBuffer()));
  return Response.json({ ok: true });
});
