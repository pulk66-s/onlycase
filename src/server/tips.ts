import { applyTipsAction, type TipsAction } from "@/lib/tips";
import { prisma } from "./db";

/** The member's onboarding tips, as `/api/me` and `PUT /api/me/tips` return them. */
export type TipsView = { tipsSeen: string[]; tipsOff: boolean };

/**
 * Marks a tip seen, turns tips off or on, or starts over (see `applyTipsAction`). The row is locked while it is read and
 * written, so two devices dismissing tips at once both count.
 */
export async function updateTips(userId: string, action: TipsAction): Promise<TipsView> {
  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ tipsSeen: string[] | null; tipsOff: boolean }[]>`
      SELECT "tipsSeen", "tipsOff" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const next = applyTipsAction({ seen: row.tipsSeen ?? [], off: row.tipsOff }, action);
    const user = await tx.user.update({ where: { id: userId }, data: { tipsSeen: next.seen, tipsOff: next.off }, select: { tipsSeen: true, tipsOff: true } });
    return { tipsSeen: user.tipsSeen, tipsOff: user.tipsOff };
  });
}
