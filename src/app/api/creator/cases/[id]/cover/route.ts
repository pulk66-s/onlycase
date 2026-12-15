import { requireUser } from "@/server/auth";
import { removeCaseCover, setCaseCover } from "@/server/creator";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { MAX_UPLOAD_BYTES } from "@/server/storage";
import { MULTIPART_ENVELOPE_BYTES, readUploadForm } from "@/server/upload-body";

/** The drop's own image (flag `caseCovers`). A body larger than the largest image accepted (12 MB) is refused before it is buffered. */
export const POST = handle(async (req, ctx: RouteContext<"/api/creator/cases/[id]/cover">) => {
  const user = await requireUser();
  await rateLimit(`upload:${user.id}`, 120, 3_600_000);
  const form = await readUploadForm(req, MAX_UPLOAD_BYTES + MULTIPART_ENVELOPE_BYTES, () => new AppError("INVALID_IMAGE", "Image is empty or too large (12 MB maximum)."));
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError("INVALID_IMAGE", "No file received.");
  await setCaseCover(user.id, (await ctx.params).id, Buffer.from(await file.arrayBuffer()));
  return Response.json({ ok: true });
});

/** Back to the collection's cover. */
export const DELETE = handle(async (_req, ctx: RouteContext<"/api/creator/cases/[id]/cover">) => {
  const user = await requireUser();
  await removeCaseCover(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
