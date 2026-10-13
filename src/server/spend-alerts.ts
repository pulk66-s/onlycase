import { asLocale } from "@/i18n/config";
import { spendAlertLevel } from "@/lib/spend-alert";
import { prisma } from "./db";
import { applyDueLimit } from "./limit";
import { mails, sendMail } from "./mail";
import { weeklySpendCents } from "./purchases";

const REPEAT_AFTER_MS = 7 * 86_400_000;

/**
 * After a payment: emails the user when their weekly spending crosses an alert level (80 % of their limit, limit reached,
 * or a high amount without any limit). Each level is sent at most once per 7 days, and only if the user keeps alerts on.
 */
export async function checkSpendAlert(userId: string) {
  await applyDueLimit(prisma, userId);
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, locale: true, weeklySpendLimitCents: true, spendAlertEmails: true, deletedAt: true } });
  if (!user || user.deletedAt || !user.spendAlertEmails) return;
  const spent = await weeklySpendCents(prisma, userId);
  const level = spendAlertLevel(spent, user.weeklySpendLimitCents);
  if (!level) return;
  const recent = await prisma.spendAlert.count({ where: { userId, level, createdAt: { gte: new Date(Date.now() - REPEAT_AFTER_MS) } } });
  if (recent > 0) return;
  await prisma.spendAlert.create({ data: { userId, level } });
  await sendMail(mails.spendAlert(user.email, { level, spentCents: spent, limitCents: user.weeklySpendLimitCents }, asLocale(user.locale)));
}
