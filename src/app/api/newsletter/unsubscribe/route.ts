import { translator } from "@/i18n/translate";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { requestLocale } from "@/server/locales";
import { appUrl } from "@/server/mail";
import { unsubscribePageHtml } from "@/server/newsletter-email";
import { setNewsletterSubscription, verifyUnsubscribeToken } from "@/server/newsletter-unsubscribe";
import { readForm } from "@/server/request-body";

/**
 * The unsubscribe link of each newsletter (signed, see newsletter-unsubscribe.ts). GET only shows a confirmation page
 * (mail scanners open links on their own); the POST of its button unsubscribes, as does the one-click POST a mail app sends
 * from the List-Unsubscribe-Post header (RFC 8058: token in the address, body `List-Unsubscribe=One-Click`, no Origin).
 * No same-origin check: the signed token is what authorises it, and unsubscribing is all it can do.
 */
const page = (html: string, status = 200) =>
  new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "same-origin" } });

async function respond(req: Request, token: string | null, confirm: boolean) {
  const locale = await requestLocale(req);
  const t = translator(locale);
  const base = { lang: locale, home: appUrl(), homeLabel: t("Open OnlyCase") };
  try {
    const userId = verifyUnsubscribeToken(token ?? "");
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { newsletterOptOutAt: true, deletedAt: true } });
    if (!user || user.deletedAt) return page(unsubscribePageHtml({ ...base, title: t("This account no longer exists") }), 404);
    if (!confirm) {
      if (user.newsletterOptOutAt) return page(unsubscribePageHtml({ ...base, title: t("You no longer receive the newsletter"), note: t("You can turn it back on in your profile.") }));
      return page(unsubscribePageHtml({ ...base, title: t("Stop receiving the newsletter?"), note: t("You will no longer receive the weekly OnlyCase newsletter. Account emails (security, purchases) are still sent."), form: { token: token!, button: t("Unsubscribe") } }));
    }
    await setNewsletterSubscription(userId, false);
    return page(unsubscribePageHtml({ ...base, title: t("You no longer receive the newsletter"), note: t("You can turn it back on in your profile.") }));
  } catch (e) {
    if (e instanceof AppError) return page(unsubscribePageHtml({ ...base, title: t(e.message) }), e.status);
    console.error(e);
    return page(unsubscribePageHtml({ ...base, title: t("Something went wrong. Turn the newsletter off in your profile instead.") }), 500);
  }
}

export async function GET(req: Request) {
  return respond(req, new URL(req.url).searchParams.get("t"), false);
}

export async function POST(req: Request) {
  const form = await readForm(req).catch(() => null);
  const field = form?.get("t");
  return respond(req, typeof field === "string" ? field : new URL(req.url).searchParams.get("t"), true);
}
