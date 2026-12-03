import { MAX_RELEASE_REQUEST_BYTES } from "@/lib/model-releases";
import { requireUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { uploadRelease } from "@/server/model-releases";
import { rateLimit } from "@/server/ratelimit";
import { readUploadForm } from "@/server/upload-body";

/**
 * Attaches a signed model release (multipart `file`: PDF, JPEG or PNG) to one person depicted. Stored encrypted.
 * The declared size is checked before the body is read: no Content-Length, or more than the limit, is refused at once; the
 * body is then read capped (a client sending more than it declared is cut off too).
 */
export const POST = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/depicted/[personId]/release">) => {
  const user = await requireUser();
  const declared = req.headers.get("content-length");
  if (declared === null || !/^\d+$/.test(declared) || Number(declared) > MAX_RELEASE_REQUEST_BYTES) {
    throw new AppError("INVALID_IMAGE", "Upload the signed release as a PDF, JPEG or PNG file (10 MB maximum).");
  }
  await rateLimit(`upload:${user.id}`, 120, 3_600_000);
  const { id, personId } = await ctx.params;
  const form = await readUploadForm(req, MAX_RELEASE_REQUEST_BYTES, () => new AppError("INVALID_IMAGE", "Upload the signed release as a PDF, JPEG or PNG file (10 MB maximum)."));
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError("INVALID_IMAGE", "No file received.");
  return Response.json(await uploadRelease(user.id, id, personId, Buffer.from(await file.arrayBuffer())));
});
