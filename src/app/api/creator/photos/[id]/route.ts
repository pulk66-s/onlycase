import { z } from "zod";
import { requireUser } from "@/server/auth";
import { deletePhoto, updatePhoto } from "@/server/creator";
import { handle } from "@/server/http";

const body = z.object({
  title: z.string().max(60).optional(),
  rarity: z.enum(["COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY"]).optional(),
  isBonus: z.boolean().optional(),
});

export const PATCH = handle(async (req, ctx: RouteContext<"/api/creator/photos/[id]">) => {
  const user = await requireUser();
  await updatePhoto(user.id, (await ctx.params).id, body.parse(await req.json()));
  return Response.json({ ok: true });
});

export const DELETE = handle(async (_req, ctx: RouteContext<"/api/creator/photos/[id]">) => {
  const user = await requireUser();
  await deletePhoto(user.id, (await ctx.params).id);
  return Response.json({ ok: true });
});
