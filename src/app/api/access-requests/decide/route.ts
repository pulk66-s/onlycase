import { requestLocale } from "@/server/locales";
import { translator } from "@/i18n/translate";
import { decisionPageHtml, verifyAccessAction } from "@/server/access-email";
import { decideAccessRequest } from "@/server/access-requests";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { assertSameOrigin } from "@/server/http";
import { appUrl } from "@/server/mail";
import { readForm } from "@/server/request-body";

/**
 * Accept / decline buttons of the "new access request" email (signed link, see access-email.ts).
 * GET only shows a confirmation page (mail scanners open links on their own); the POST of its button decides.
 * Referrer-Policy same-origin (not no-referrer): the token stays off other sites, and the form POST keeps its Origin header.
 */
const page = (html: string, status = 200) =>
  new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "same-origin" } });

async function respond(req: Request, token: string | null, confirm: boolean) {
  const locale = await requestLocale(req);
  const t = translator(locale);
  const home = appUrl();
  try {
    if (confirm) assertSameOrigin(req);
    const { id, action } = verifyAccessAction(token ?? "");
    const found = await prisma.accessRequest.findUnique({ where: { id }, include: { referrer: { select: { username: true } } } });
    if (!found) return page(decisionPageHtml(locale, { title: t("This request no longer exists"), home }), 404);
    const r = { ...found, referrer: found.referrer?.username ?? null };
    const target = action === "approve" ? "APPROVED" : "REJECTED";
    if (r.status === target) {
      return page(decisionPageHtml(locale, { title: action === "approve" ? t("Already accepted") : t("Already declined"), info: r, home }));
    }
    if (!confirm) {
      const title = action === "approve" ? t("Accept this request?") : t("Decline this request?");
      const note = r.status !== "PENDING" ? t("This request was already {status}: confirming changes the decision.", { status: r.status === "APPROVED" ? t("accepted") : t("declined") }) : undefined;
      return page(decisionPageHtml(locale, { title, info: r, note, form: { token: token!, action }, home }));
    }
    const { mailed } = await decideAccessRequest(id, action === "approve");
    if (action === "reject") return page(decisionPageHtml(locale, { title: t("Request declined"), info: r, home }));
    return page(decisionPageHtml(locale, {
      title: t("Access granted"), info: r, home,
      note: mailed ? t("An email with the sign-up link was sent to {email}.", { email: r.email }) : t("The email couldn't be sent: tell {email} they can sign up.", { email: r.email }),
    }));
  } catch (e) {
    if (e instanceof AppError) return page(decisionPageHtml(locale, { title: t(e.message), home }), e.status);
    console.error(e);
    return page(decisionPageHtml(locale, { title: t("Something went wrong. Use the moderation panel instead."), home }), 500);
  }
}

export async function GET(req: Request) {
  return respond(req, new URL(req.url).searchParams.get("t"), false);
}

export async function POST(req: Request) {
  const form = await readForm(req).catch(() => null);
  const token = form?.get("t");
  return respond(req, typeof token === "string" ? token : null, true);
}
