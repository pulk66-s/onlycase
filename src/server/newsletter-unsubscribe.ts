import { createHmac, timingSafeEqual } from "node:crypto";
import { emailActionSecret } from "./access-email";
import { prisma } from "./db";
import { AppError } from "./errors";
import { appUrl } from "./mail";

/**
 * The unsubscribe link of each newsletter copy: `<user id>.<HMAC>` signed with EMAIL_ACTION_SECRET, with no expiry (a link
 * in an old newsletter must keep working). The link opens a confirmation page (mail scanners fetch every link they see);
 * the button of that page, or the one-click POST of the mail app (List-Unsubscribe-Post), unsubscribes.
 */
const PURPOSE = "newsletter-unsubscribe:";
const mac = (key: string, userId: string) => createHmac("sha256", key).update(PURPOSE + userId).digest("base64url");

export function unsubscribeToken(userId: string): string | null {
  const key = emailActionSecret();
  return key ? `${userId}.${mac(key, userId)}` : null;
}

/** The member's unsubscribe link; without EMAIL_ACTION_SECRET (production misconfigured), the site (the switch is in the profile). */
export function unsubscribeUrl(userId: string) {
  const token = unsubscribeToken(userId);
  return token ? `${appUrl()}/api/newsletter/unsubscribe?t=${encodeURIComponent(token)}` : appUrl();
}

/** The member a token stands for, or INVALID_TOKEN. */
export function verifyUnsubscribeToken(token: string): string {
  const invalid = new AppError("INVALID_TOKEN", "This link is invalid or has expired.");
  const key = emailActionSecret();
  const dot = token.lastIndexOf(".");
  if (!key || dot <= 0) throw invalid;
  const userId = token.slice(0, dot);
  const expected = Buffer.from(mac(key, userId));
  const given = Buffer.from(token.slice(dot + 1));
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw invalid;
  return userId;
}

/** Turns the newsletter off (or back on) for a member. Unsubscribing twice keeps the first date. */
export async function setNewsletterSubscription(userId: string, subscribed: boolean) {
  if (subscribed) await prisma.user.updateMany({ where: { id: userId }, data: { newsletterOptOutAt: null } });
  else await prisma.user.updateMany({ where: { id: userId, newsletterOptOutAt: null }, data: { newsletterOptOutAt: new Date() } });
}
