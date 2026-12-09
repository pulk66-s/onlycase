import { createHmac, timingSafeEqual } from "node:crypto";
import { LOCALE_FORMAT_TAGS, type Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { AppError } from "./errors";

/**
 * One-click decisions from the "new access request" email. The links carry a signed, expiring token (HMAC with
 * EMAIL_ACTION_SECRET) and only open a confirmation page: mail scanners (Outlook Safe Links…) fetch every link they see,
 * so nothing may change on GET. The decision itself is the POST of the button on that page.
 */
export type AccessAction = "approve" | "reject";
const LINK_TTL_MS = 14 * 86_400_000;
const DEV_FALLBACK_SECRET = "dev-only-email-action-secret";

/** EMAIL_ACTION_SECRET, with a fixed fallback outside production; null when production has none. Also signs the newsletter unsubscribe links. */
export function emailActionSecret(): string | null {
  const s = process.env.EMAIL_ACTION_SECRET;
  if (s) return s;
  return process.env.NODE_ENV === "production" ? null : DEV_FALLBACK_SECRET;
}

const mac = (key: string, payload: string) => createHmac("sha256", key).update(payload).digest("base64url");

/** Signed token for this decision, or null when EMAIL_ACTION_SECRET isn't configured (the email then only links to the panel). */
export function signAccessAction(requestId: string, action: AccessAction, now = Date.now()): string | null {
  const key = emailActionSecret();
  if (!key) return null;
  const payload = Buffer.from(JSON.stringify({ id: requestId, a: action, exp: now + LINK_TTL_MS })).toString("base64url");
  return `${payload}.${mac(key, payload)}`;
}

export function verifyAccessAction(token: string, now = Date.now()): { id: string; action: AccessAction } {
  const invalid = new AppError("INVALID_TOKEN", "This link is invalid or has expired.");
  const key = emailActionSecret();
  const [payload, sig] = token.split(".");
  if (!key || !payload || !sig) throw invalid;
  const expected = Buffer.from(mac(key, payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw invalid;
  let data: { id?: unknown; a?: unknown; exp?: unknown };
  try { data = JSON.parse(Buffer.from(payload, "base64url").toString()); } catch { throw invalid; }
  if (typeof data.id !== "string" || (data.a !== "approve" && data.a !== "reject") || typeof data.exp !== "number" || data.exp < now) throw invalid;
  return { id: data.id, action: data.a };
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** `referrer`: username of the member whose referral link the person came through, if any. */
export type RequestInfo = { email: string; firstName: string; lastName: string; username?: string | null; creator: boolean; message: string | null; createdAt?: Date; referrer?: string | null };

/** "First Last" of an access request (the last name is empty on requests made before it was asked). */
export const fullName = (r: { firstName: string; lastName: string }) => `${r.firstName} ${r.lastName}`.trim();

const button = (href: string, label: string, color: string) =>
  `<a href="${esc(href)}" style="display:inline-block;padding:12px 22px;margin:4px 8px 4px 0;border-radius:999px;background:${color};color:#fff;font-weight:700;text-decoration:none">${esc(label)}</a>`;

function infoRows(req: RequestInfo, locale: Locale) {
  const t = translator(locale);
  const row = (k: string, v: string) => `<tr><td style="padding:6px 12px 6px 0;color:#667;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0">${v}</td></tr>`;
  return `<table style="border-collapse:collapse;font-size:15px;margin:12px 0">
${row(t("Name"), esc(fullName(req)))}
${req.username ? row(t("Wished username"), esc(`@${req.username}`)) : ""}
${row(t("Email"), `<a href="mailto:${esc(req.email)}" style="color:#0a84c6">${esc(req.email)}</a>`)}
${row(t("Profile"), esc(req.creator ? t("Creator: wants to publish collections") : t("Collector")))}
${req.referrer ? row(t("Referred by"), esc(`@${req.referrer}`)) : ""}
${req.createdAt ? row(t("Sent on"), esc(new Intl.DateTimeFormat(LOCALE_FORMAT_TAGS[locale], { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" }).format(req.createdAt))) : ""}
${row(t("Message"), req.message ? esc(req.message).replace(/\n/g, "<br>") : `<i style="color:#889">${esc(t("No message"))}</i>`)}
</table>`;
}

/** HTML body of the notification email. Without signed links (no secret), only the panel link is shown. */
export function accessRequestedHtml(req: RequestInfo, links: { panel: string; approve: string | null; reject: string | null }, locale: Locale) {
  const t = translator(locale);
  const buttons = links.approve && links.reject
    ? `<p style="margin:20px 0 8px">${button(links.approve, t("Accept"), "#16a34a")}${button(links.reject, t("Decline"), "#dc2626")}</p>
<p style="font-size:12px;color:#889;margin:0 0 16px">${esc(t("Each button opens a confirmation page. The links work for 14 days."))}</p>`
    : "";
  return `<!doctype html><html lang="${locale}"><body style="margin:0;padding:24px;background:#f4f6f8;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b2631">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:14px;padding:28px">
<div style="font-size:22px;font-weight:900">Only<span style="color:#00aff0">Case</span></div>
<h1 style="font-size:19px;margin:18px 0 4px">${esc(t("New beta access request"))}</h1>
${infoRows(req, locale)}
${buttons}
<p style="font-size:13px;margin:8px 0 0"><a href="${esc(links.panel)}" style="color:#0a84c6">${esc(t("Open the moderation panel"))}</a></p>
</div></body></html>`;
}

/** Confirmation / result page served by /api/access-requests/decide (self-contained, no script). */
export function decisionPageHtml(locale: Locale, body: { title: string; info?: RequestInfo; note?: string; form?: { token: string; action: AccessAction }; home: string }) {
  const t = translator(locale);
  const form = body.form
    ? `<form method="post" style="margin:20px 0 0"><input type="hidden" name="t" value="${esc(body.form.token)}">
<button type="submit" style="font:inherit;font-weight:700;border:0;border-radius:999px;padding:12px 22px;color:#fff;cursor:pointer;background:${body.form.action === "approve" ? "#16a34a" : "#dc2626"}">${esc(body.form.action === "approve" ? t("Confirm: accept") : t("Confirm: decline"))}</button></form>`
    : "";
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(body.title)} · OnlyCase</title></head>
<body style="margin:0;padding:24px 16px;background:#f4f6f8;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b2631">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:14px;padding:28px">
<div style="font-size:22px;font-weight:900">Only<span style="color:#00aff0">Case</span></div>
<h1 style="font-size:20px;margin:18px 0 4px">${esc(body.title)}</h1>
${body.info ? infoRows(body.info, locale) : ""}
${body.note ? `<p style="color:#556">${esc(body.note)}</p>` : ""}
${form}
<p style="font-size:13px;margin:20px 0 0"><a href="${esc(body.home)}" style="color:#0a84c6">${esc(t("Open the moderation panel"))}</a></p>
</div></body></html>`;
}
