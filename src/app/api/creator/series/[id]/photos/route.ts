import { z } from "zod";
import { requireUser } from "@/server/auth";
import { addPhoto } from "@/server/creator";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";

const meta = z.object({
  title: z.string().max(60).optional(),
  rarity: z.enum(["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"]).optional(),
  isBonus: z.enum(["true", "false"]).optional(),
});

/** Ajoute une photo (multipart : `file`, et optionnellement `title`, `rarity`, `isBonus`). Une photo par requête. */
export const POST = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/photos">) => {
  const user = await requireUser();
  rateLimit(`upload:${user.id}`, 120, 3_600_000);
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError("INVALID_IMAGE", "Aucun fichier reçu.");
  const m = meta.parse({
    title: (form.get("title") as string | null) ?? undefined,
    rarity: (form.get("rarity") as string | null) ?? undefined,
    isBonus: (form.get("isBonus") as string | null) ?? undefined,
  });
  const photo = await addPhoto(user.id, (await ctx.params).id, Buffer.from(await file.arrayBuffer()), { title: m.title, rarity: m.rarity, isBonus: m.isBonus === "true" });
  return Response.json({ id: photo.id, number: photo.number });
});
