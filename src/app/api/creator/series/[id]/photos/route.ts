import { z } from "zod";
import { depictedSchema } from "@/lib/model-releases";
import { requireUser } from "@/server/auth";
import { addPhoto } from "@/server/creator";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { MAX_VIDEO_BYTES } from "@/server/storage";
import { MULTIPART_ENVELOPE_BYTES, readUploadForm } from "@/server/upload-body";

const meta = z.object({
  title: z.string().max(60).optional(),
  rarity: z.string().max(24).optional(),
  isBonus: z.enum(["true", "false"]).optional(),
  depicted: z.string().max(20_000).optional(),
});

/** `depicted` (JSON) is the list of the people depicted: required for a live collection while the `modelReleases` flag is on. */
function parseDepicted(raw: string | undefined) {
  if (raw === undefined) return undefined;
  let v: unknown;
  try { v = JSON.parse(raw); } catch { throw new AppError("INVALID_INPUT", "Invalid list of people depicted."); }
  return depictedSchema.parse(v);
}

/**
 * Adds a photo (multipart: `file`, and optionally `title`, `rarity`, `isBonus`, `depicted`). One photo per request.
 * A body larger than the largest file accepted (a 50 MB video) is refused before it is buffered.
 */
export const POST = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/photos">) => {
  const user = await requireUser();
  await rateLimit(`upload:${user.id}`, 120, 3_600_000);
  const form = await readUploadForm(req, MAX_VIDEO_BYTES + MULTIPART_ENVELOPE_BYTES, () => new AppError("INVALID_IMAGE", "Video is empty or too large (50 MB maximum)."));
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError("INVALID_IMAGE", "No file received.");
  const m = meta.parse({
    title: (form.get("title") as string | null) ?? undefined,
    rarity: (form.get("rarity") as string | null) ?? undefined,
    isBonus: (form.get("isBonus") as string | null) ?? undefined,
    depicted: (form.get("depicted") as string | null) ?? undefined,
  });
  const photo = await addPhoto(user.id, (await ctx.params).id, Buffer.from(await file.arrayBuffer()), {
    title: m.title, rarity: m.rarity, isBonus: m.isBonus === "true", depicted: parseDepicted(m.depicted),
  });
  return Response.json({ id: photo.id, number: photo.number });
});
