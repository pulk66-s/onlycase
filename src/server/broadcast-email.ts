import type { Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { esc } from "./access-email";

/** Placeholders the super admin can use in a broadcast, replaced per recipient. */
export const BROADCAST_PLACEHOLDERS = ["{username}"] as const;

export const personalize = (text: string, r: { username: string }) => text.replaceAll("{username}", r.username);

/** Escaped text with clickable links and line breaks. */
export const richText = (text: string) =>
  text
    .split(/(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)»])/)
    .map((part, i) => (i % 2 ? `<a href="${esc(part)}" style="color:#0a84c6">${esc(part)}</a>` : esc(part)))
    .join("")
    .replace(/\n/g, "<br>");

/** Plain-text footer: why the member receives it. */
export const broadcastFooter = (locale: Locale, home: string) =>
  translator(locale)("You receive this email because you have an OnlyCase account: {link}", { link: home });

/** HTML body of a broadcast: the admin's text (already personalized) in the OnlyCase frame. */
export function broadcastHtml(subject: string, body: string, locale: Locale, home: string) {
  const t = translator(locale);
  return `<!doctype html><html lang="${locale}"><body style="margin:0;padding:24px;background:#f4f6f8;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b2631">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:14px;padding:28px">
<div style="font-size:22px;font-weight:900">Only<span style="color:#00aff0">Case</span></div>
<h1 style="font-size:19px;margin:18px 0 12px">${esc(subject)}</h1>
<div style="font-size:15px">${richText(body)}</div>
</div>
<p style="max-width:560px;margin:14px auto 0;font-size:12px;color:#889;text-align:center">${esc(t("You receive this email because you have an OnlyCase account."))} <a href="${esc(home)}" style="color:#889">OnlyCase</a></p>
</body></html>`;
}
