import { z } from "zod";
import { requireUser } from "@/server/auth";
import { craftPhoto } from "@/server/craft";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";

const body = z.object({ photoId: z.string().min(1) });

export const POST = handle(async (req, ctx: RouteContext<"/api/series/[slug]/craft">) => {
  const { slug } = await ctx.params;
  const user = await requireUser();
  const { photoId } = body.parse(await req.json());
  const photo = await prisma.photo.findFirst({ where: { id: photoId, series: { slug } }, select: { id: true } });
  if (!photo) throw new AppError("NOT_FOUND");
  return Response.json(await craftPhoto(user.id, photo.id));
});
