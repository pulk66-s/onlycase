import { esc } from "./access-email";
import { richText } from "./broadcast-email";

/**
 * The weekly newsletter as an email (src/server/newsletter.ts). Written in French, as the super admin writes it (the closed
 * beta's members are French-speaking). Sent as an HTML broadcast: `{username}` is replaced for each member, and
 * `{unsubscribe}` by their own unsubscribe link (mails.broadcast).
 */
export const NEWSLETTER_KINDS = ["feature", "improvement", "fix", "idea"] as const;
export type NewsletterKind = (typeof NEWSLETTER_KINDS)[number];

/** Section headings, in the order the email lists them. */
export const SECTION_TITLES: Record<NewsletterKind, string> = {
  feature: "✨ Nouveautés",
  improvement: "🛠️ Améliorations",
  fix: "🐞 Corrections",
  idea: "💡 Vos idées, livrées",
};

export const UNSUBSCRIBE_PLACEHOLDER = "{unsubscribe}";

export type NewsletterContent = {
  subject: string;
  intro: string;
  outro: string;
  items: { kind: NewsletterKind; title: string; body: string; include: boolean }[];
};

/** The items that go out, grouped by section in the email's order (empty sections left out). */
export function sections(items: NewsletterContent["items"]) {
  return NEWSLETTER_KINDS.map((kind) => ({ kind, title: SECTION_TITLES[kind], items: items.filter((i) => i.include && i.kind === kind && i.title.trim()) }))
    .filter((s) => s.items.length > 0);
}

/** The complete HTML email. `home` is the site's address (APP_URL). */
export function newsletterHtml(n: NewsletterContent, home: string) {
  const body = sections(n.items).map((s) => `<h2 style="font-size:17px;margin:26px 0 8px">${esc(s.title)}</h2>
${s.items.map((i) => `<div style="margin:0 0 14px"><div style="font-weight:700">${esc(i.title.trim())}</div>${i.body.trim() ? `<div style="color:#3b4652">${richText(i.body.trim())}</div>` : ""}</div>`).join("\n")}`).join("\n");
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(n.subject)}</title></head>
<body style="margin:0;padding:24px;background:#f4f6f8;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b2631">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:14px;padding:28px">
<div style="font-size:22px;font-weight:900">Only<span style="color:#00aff0">Case</span></div>
<h1 style="font-size:20px;margin:18px 0 12px">${esc(n.subject)}</h1>
${n.intro.trim() ? `<div>${richText(n.intro.trim())}</div>` : ""}
${body}
${n.outro.trim() ? `<div style="margin:22px 0 0">${richText(n.outro.trim())}</div>` : ""}
<p style="margin:24px 0 0"><a href="${esc(home)}" style="display:inline-block;background:#00aff0;color:#fff;font-weight:700;text-decoration:none;border-radius:999px;padding:11px 22px">Ouvrir OnlyCase</a></p>
</div>
<p style="max-width:560px;margin:14px auto 0;font-size:12px;color:#889;text-align:center">Vous recevez cette newsletter car vous avez un compte <a href="${esc(home)}" style="color:#889">OnlyCase</a>. <a href="${UNSUBSCRIBE_PLACEHOLDER}" style="color:#889">Ne plus recevoir la newsletter</a></p>
</body></html>`;
}

/** The small page of the unsubscribe link (confirmation, then result), in the OnlyCase frame. */
export function unsubscribePageHtml(p: { lang: string; title: string; note?: string; form?: { token: string; button: string }; home: string; homeLabel: string }) {
  const form = p.form
    ? `<form method="post" style="margin:20px 0 0"><input type="hidden" name="t" value="${esc(p.form.token)}">
<button type="submit" style="font:inherit;font-weight:700;border:0;border-radius:999px;padding:12px 22px;color:#fff;cursor:pointer;background:#1b2631">${esc(p.form.button)}</button></form>`
    : "";
  return `<!doctype html><html lang="${esc(p.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(p.title)} · OnlyCase</title></head>
<body style="margin:0;padding:24px 16px;background:#f4f6f8;font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b2631">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:14px;padding:28px">
<div style="font-size:22px;font-weight:900">Only<span style="color:#00aff0">Case</span></div>
<h1 style="font-size:20px;margin:18px 0 4px">${esc(p.title)}</h1>
${p.note ? `<p style="color:#556">${esc(p.note)}</p>` : ""}
${form}
<p style="font-size:13px;margin:20px 0 0"><a href="${esc(p.home)}" style="color:#0a84c6">${esc(p.homeLabel)}</a></p>
</div></body></html>`;
}
