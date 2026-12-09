import { asLocale } from "@/i18n/config";
import type { TFunction } from "@/i18n/translate";
import { prisma } from "./db";
import { appUrl, mails, sendMail } from "./mail";
import { superAdminEmail } from "./super-admin";

/** The moderation tab an email links to (`/#admin=<section>`, opened by the app). */
export type ReviewSection = "review" | "reports" | "collections" | "messages" | "feedback" | "budgets" | "users" | "notices" | "complaints";

/** Something new for a moderator to look at. The text is built per recipient, in their language. */
export type ReviewAlert = {
  /** Template name in the email log. */
  kind: "FEEDBACK_RECEIVED" | "PHOTO_REPORTED" | "SERIES_REPORTED" | "MESSAGE_REPORTED" | "SERIES_SUBMITTED" | "PHOTOS_SUBMITTED" | "BUDGET_REQUESTED" | "STORAGE_QUOTA_NEAR" | "STORAGE_QUOTA_REACHED" | "NOTICE_RECEIVED" | "COMPLAINT_RECEIVED";
  section: ReviewSection;
  subject: (t: TFunction) => string;
  lines: (t: TFunction) => (string | null)[];
};

/** Who gets moderation emails: the super admin (SUPER_ADMIN_EMAIL), or every admin when it isn't set. */
export async function reviewRecipients() {
  const only = superAdminEmail();
  const admins = await prisma.user.findMany({ where: only ? { email: only } : { role: "ADMIN", deletedAt: null }, select: { email: true, locale: true } });
  return admins.length ? admins : only ? [{ email: only, locale: "fr" }] : [];
}

/** Emails the moderators. Never throws: callers don't await it, so the member's answer never depends on the mail server. */
export async function notifyReview(alert: ReviewAlert) {
  try {
    for (const a of await reviewRecipients()) await sendMail(mails.toReview(a.email, alert, `${appUrl()}/#admin=${alert.section}`, asLocale(a.locale)));
  } catch (e) {
    console.error(`${alert.kind} notification failed`, e);
  }
}
