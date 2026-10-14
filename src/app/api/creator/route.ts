import { requireUser } from "@/server/auth";
import { getStudio } from "@/server/creator";
import { handle } from "@/server/http";
import { listCreatorPlans } from "@/server/subscriptions";
import { prisma } from "@/server/db";

/** Creator studio: profile, collections, photos, draws, subscription plans and sales (creator = null if creator mode was never enabled). */
export const GET = handle(async () => {
  const user = await requireUser();
  const [studio, creator] = await Promise.all([getStudio(user.id), prisma.creator.findUnique({ where: { userId: user.id }, select: { id: true, revenueShareBps: true } })]);
  return Response.json({ ...studio, plans: creator ? await listCreatorPlans(creator.id, creator.revenueShareBps) : [] });
});
