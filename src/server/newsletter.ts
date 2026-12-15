import { randomUUID } from "node:crypto";
import type { Newsletter, Prisma } from "@/generated/prisma/client";
import { z } from "zod";
import { asLocale } from "@/i18n/config";
import { FLAG_KEYS, FLAGS, isFlagKey, type FlagKey } from "@/lib/flags";
import { notifyAt, periodOfWeek, previousWeek, weekContaining, type NewsletterPeriod } from "@/lib/newsletter-week";
import { createBroadcast } from "./broadcasts";
import { prisma } from "./db";
import { AppError } from "./errors";
import { getFlags, isEnabled, requireFlag } from "./flags";
import { appUrl, mails, sendMail } from "./mail";
import { NEWSLETTER_KINDS, newsletterHtml, sections, type NewsletterKind } from "./newsletter-email";
import { unsubscribeUrl } from "./newsletter-unsubscribe";
import { superAdminEmail } from "./super-admin";

/**
 * The weekly newsletter (flag `newsletter`, docs/NEWSLETTER.md). Each week (Monday → Monday, Paris) has one row:
 *  - once the week is over, `runWeeklyNewsletter` drafts it with what the server knows (flags switched on that week,
 *    feature requests shipped that week);
 *  - the weekly Claude job (tools/newsletter/, on the owner's computer) reads the changes deployed that week in git and
 *    pushes member-facing items (`pushNewsletterItems`, admin:write token);
 *  - on Monday at 10:00 (Paris) the super admin is emailed that the draft is ready; they edit it in Emails → Weekly
 *    newsletter, send themselves a test, then send it (an HTML broadcast, unsubscribed members left out) or skip the week.
 * Nothing reaches the members before the super admin sends it. What they edited by hand is never overwritten by a later
 * automatic pass (`edited`).
 */
export const NEWSLETTER_SOURCES = ["flag", "feature-request", "claude", "manual"] as const;
export type NewsletterSource = (typeof NEWSLETTER_SOURCES)[number];
export type NewsletterItem = {
  id: string;
  kind: NewsletterKind;
  title: string;
  body: string;
  /** Goes out with the newsletter. */
  include: boolean;
  source: NewsletterSource;
  /** What it is about, so a later pass updates it instead of adding a copy: "flag:<key>", "fr:<feature request id>", "pr:<n>"… */
  ref: string | null;
  /** For the super admin only, never sent: where it comes from, what to check. */
  note: string;
  /** Changed by the super admin: automatic passes leave it alone. */
  edited: boolean;
  /** Deleted by the super admin: kept (never sent, not shown) so no automatic pass brings it back. */
  removed?: boolean;
};

export const MAX_ITEMS = 60;
const MAX_TITLE = 200;
const MAX_ITEM_BODY = 2_000;
const MAX_TEXT = 4_000;

export const DEFAULT_SUBJECT = "Les nouveautés OnlyCase de la semaine";
export const DEFAULT_INTRO = "Bonjour {username},\n\nVoici ce qui a changé sur OnlyCase cette semaine.";
export const DEFAULT_OUTRO = "Un bug, une idée ? Dites-le-nous depuis le bouton « Feedback » de l'app ou proposez-la sur le tableau des idées. Merci de faire vivre la bêta !";

/** Flags whose switching on means nothing to the members (operations, compliance, the newsletter itself): never proposed. */
const INTERNAL_FLAGS = new Set<FlagKey>(["signups", "beta", "ageVerification", "kycVerification", "retentionPurge", "clientErrors", "retainDeletedIdentity", "privateMedia", "newsletter", "jurisdictions"]);

const itemInput = z.object({
  id: z.string().max(64).optional(),
  kind: z.enum(NEWSLETTER_KINDS),
  title: z.string().max(MAX_TITLE),
  body: z.string().max(MAX_ITEM_BODY).default(""),
  include: z.boolean().default(true),
  source: z.enum(NEWSLETTER_SOURCES).optional(),
  ref: z.string().max(200).nullish(),
  note: z.string().max(MAX_ITEM_BODY).default(""),
});
export type NewsletterItemInput = z.input<typeof itemInput>;

/** The version the super admin was looking at (`updatedAt` of the panel's copy): a draft changed since is refused. */
const seenVersion = z.coerce.date();

/** Body of the super admin's save. */
export const newsletterEdit = z.object({
  week: z.string().max(10),
  updatedAt: seenVersion,
  subject: z.string().max(200),
  intro: z.string().max(MAX_TEXT),
  outro: z.string().max(MAX_TEXT),
  items: z.array(itemInput).max(MAX_ITEMS),
});

/** Body of the weekly Claude job's push. `week` omitted: the last full week. */
export const newsletterPush = z.object({
  week: z.string().max(10).optional(),
  items: z.array(itemInput).max(MAX_ITEMS),
});

const fmtDay = (d: Date) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(d);

function itemsOf(n: Pick<Newsletter, "items">): NewsletterItem[] {
  return Array.isArray(n.items) ? (n.items as unknown as NewsletterItem[]) : [];
}

const toItem = (i: z.output<typeof itemInput>, source: NewsletterSource, edited: boolean, id?: string): NewsletterItem => ({
  id: id ?? i.id ?? randomUUID(), kind: i.kind, title: i.title.trim(), body: i.body.trim(), include: i.include,
  source, ref: i.ref?.trim() || null, note: i.note.trim(), edited,
});

/** Items the server proposes for a week: features switched on during it (and still on), feature requests shipped during it. */
export async function collectAutoItems(period: NewsletterPeriod): Promise<NewsletterItem[]> {
  const during = { gte: period.start, lt: period.end };
  const [toggles, state, shipped] = await Promise.all([
    prisma.moderationLog.findMany({ where: { action: "TOGGLE_FLAG", createdAt: during }, orderBy: { createdAt: "asc" }, select: { targetId: true, note: true, createdAt: true } }),
    getFlags(),
    prisma.featureRequest.findMany({ where: { status: "SHIPPED", statusChangedAt: during }, orderBy: { statusChangedAt: "asc" }, include: { user: { select: { username: true } } } }),
  ]);
  const switchedOn = new Map<FlagKey, Date>();
  for (const t of toggles) {
    if (!isFlagKey(t.targetId) || INTERNAL_FLAGS.has(t.targetId)) continue;
    if (t.note === "on") switchedOn.set(t.targetId, t.createdAt);
    else switchedOn.delete(t.targetId);
  }
  const flagItems = [...switchedOn].filter(([key]) => state[key]).map(([key, at]): NewsletterItem => ({
    id: randomUUID(), kind: "feature", title: FLAGS[key].label, body: "", include: true, source: "flag", ref: `flag:${key}`, edited: false,
    note: `Flag « ${key} » activé le ${fmtDay(at)} : à rédiger pour les membres. ${FLAGS[key].description}`,
  }));
  const ideaItems = shipped.map((r): NewsletterItem => ({
    id: randomUUID(), kind: "idea", title: r.title, body: r.response?.trim() ?? "", include: true, source: "feature-request", ref: `fr:${r.id}`, edited: false,
    note: `Idée de @${r.user.username}, marquée livrée le ${fmtDay(r.statusChangedAt!)} : ${appUrl()}/#feature=${r.id}`,
  }));
  return [...flagItems, ...ideaItems];
}

/**
 * Puts `incoming` into `current`. Items the super admin edited are never touched. An incoming item replaces the
 * unedited one with the same ref (any source: the Claude job rewrites the flag items for the members). `replaceSource`:
 * the unedited items of that source missing from `incoming` are dropped (the Claude job's push is its full list).
 */
export function mergeItems(current: NewsletterItem[], incoming: NewsletterItem[], replaceSource?: NewsletterSource): NewsletterItem[] {
  const out = current.filter((i) => i.edited || !replaceSource || i.source !== replaceSource);
  for (const item of incoming) {
    const same = item.ref ? out.findIndex((i) => i.ref === item.ref) : -1;
    if (same === -1) out.push(item);
    else if (!out[same].edited) out[same] = { ...item, id: out[same].id };
  }
  return out.slice(0, MAX_ITEMS);
}

/** The newsletter of `period`, made with the automatic items if it doesn't exist yet. */
export async function ensureDraft(period: NewsletterPeriod): Promise<Newsletter> {
  const found = await prisma.newsletter.findUnique({ where: { week: period.week } });
  if (found) return found;
  const items = await collectAutoItems(period);
  // Two instances may draft it at the same time: the unique week keeps one, the other reads it back.
  await prisma.newsletter.createMany({
    data: [{ week: period.week, periodStart: period.start, periodEnd: period.end, subject: DEFAULT_SUBJECT, intro: DEFAULT_INTRO, outro: DEFAULT_OUTRO, items: items as unknown as Prisma.InputJsonValue }],
    skipDuplicates: true,
  });
  return prisma.newsletter.findUniqueOrThrow({ where: { week: period.week } });
}

/** Adds the automatic items found since the draft was made (a flag switched on late in the week…), without duplicates. */
export async function refreshAutoItems(week: string) {
  const n = await draftOf(week);
  const auto = await collectAutoItems({ week: n.week, start: n.periodStart, end: n.periodEnd });
  const known = new Set(itemsOf(n).map((i) => i.ref));
  const fresh = auto.filter((i) => !known.has(i.ref));
  if (fresh.length) await saveItems(n, [...itemsOf(n), ...fresh].slice(0, MAX_ITEMS));
  return fresh.length;
}

function periodOf(week: string) {
  const period = periodOfWeek(week);
  if (!period) throw new AppError("INVALID_INPUT", "Unknown week.");
  return period;
}

const CHANGED = () => new AppError("INVALID_INPUT", "The newsletter changed meanwhile: reload it.");

/** The draft of `week`; with `seen`, only if it is still the version the super admin looked at (the Claude job may have pushed since). */
async function draftOf(week: string, seen?: Date) {
  const n = await prisma.newsletter.findUnique({ where: { week } });
  if (!n) throw new AppError("NOT_FOUND");
  if (n.status !== "DRAFT") throw new AppError("INVALID_INPUT", "This newsletter was already sent or skipped.");
  if (seen && +seen !== +n.updatedAt) throw CHANGED();
  return n;
}

/** Saves the items only while the row is still the version read (a send or a concurrent save in between wins). */
async function saveItems(n: Newsletter, items: NewsletterItem[], data: Prisma.NewsletterUpdateManyMutationInput = {}) {
  const { count } = await prisma.newsletter.updateMany({
    where: { id: n.id, status: "DRAFT", updatedAt: n.updatedAt },
    data: { ...data, items: items as unknown as Prisma.InputJsonValue },
  });
  if (count === 0) throw CHANGED();
}

/** The weekly Claude job's items for a week (default: the last full one); drafted first when needed. */
export async function pushNewsletterItems(input: z.input<typeof newsletterPush>, now = new Date()) {
  const { week, items } = newsletterPush.parse(input);
  const period = week ? periodOf(week) : previousWeek(now);
  await ensureDraft(period);
  const n = await draftOf(period.week);
  const incoming = items.filter((i) => i.title.trim()).map((i) => toItem(i, "claude", false, randomUUID()));
  const merged = mergeItems(itemsOf(n), incoming, "claude");
  await saveItems(n, merged);
  return { week: period.week, items: merged.length };
}

/**
 * The super admin's save. An item whose content changed (or a new one) is marked `edited`, so automatic passes leave it alone.
 * Their list is the full list: an item left out is removed.
 */
export async function saveNewsletter(input: z.input<typeof newsletterEdit>) {
  const edit = newsletterEdit.parse(input);
  const n = await draftOf(edit.week, edit.updatedAt);
  const before = new Map(itemsOf(n).map((i) => [i.id, i]));
  const kept = new Set(edit.items.map((i) => i.id).filter(Boolean));
  // Deleted items that came from a pass (a ref) stay as hidden tombstones, so that pass never adds them again.
  const tombstones = [...before.values()].filter((i) => i.ref && !kept.has(i.id)).map((i) => ({ ...i, include: false, edited: true, removed: true }));
  const items = edit.items.filter((i) => !(i.id && before.get(i.id)?.removed)).map((i) => {
    const old = i.id ? before.get(i.id) : undefined;
    if (!old) return toItem(i, "manual", true);
    const next = toItem(i, old.source, old.edited, old.id);
    const changed = next.kind !== old.kind || next.title !== old.title || next.body !== old.body || next.include !== old.include;
    return { ...next, ref: old.ref, note: old.note, edited: old.edited || changed };
  });
  const subject = edit.subject.trim();
  if (!subject) throw new AppError("INVALID_INPUT", "Write a subject.");
  await saveItems(n, [...items, ...tombstones].slice(0, MAX_ITEMS * 2), { subject, intro: edit.intro, outro: edit.outro });
  return prisma.newsletter.findUniqueOrThrow({ where: { id: n.id } });
}

/** The draft of the last full week (`previous`) or of the week under way (`current`, to prepare it early). */
export async function prepareNewsletter(which: "previous" | "current", now = new Date()) {
  const period = which === "current" ? weekContaining(now) : previousWeek(now);
  const n = await ensureDraft(period);
  if (n.status === "DRAFT") await refreshAutoItems(n.week);
  return prisma.newsletter.findUniqueOrThrow({ where: { id: n.id } });
}

/** The email as it leaves (placeholders `{username}` and `{unsubscribe}` still in). */
export function renderNewsletter(n: Pick<Newsletter, "subject" | "intro" | "outro" | "items">) {
  return newsletterHtml({ subject: n.subject, intro: n.intro, outro: n.outro, items: itemsOf(n) }, appUrl());
}

const sendable = (n: Newsletter) => {
  if (sections(itemsOf(n)).length === 0) throw new AppError("INVALID_INPUT", "Tick at least one item to send.");
  return { subject: n.subject, body: renderNewsletter(n), html: true };
};

/** Sends the newsletter to the super admin only, with their own unsubscribe link. Nothing is recorded. */
export async function sendNewsletterTest(admin: { id: string; email: string; username: string; locale: string }, week: string) {
  const n = await prisma.newsletter.findUnique({ where: { week } });
  if (!n) throw new AppError("NOT_FOUND");
  const mail = mails.broadcast(admin, sendable(n), asLocale(admin.locale), { unsubscribe: unsubscribeUrl(admin.id) });
  await sendMail({ ...mail, kind: "BROADCAST_TEST", subject: `[Test] ${mail.subject}` });
}

/**
 * Sends the newsletter to every reachable member who didn't unsubscribe. The row is claimed first (DRAFT → SENT), so it is
 * never sent twice; if recording the broadcast fails it goes back to DRAFT. The caller runs `deliverBroadcast` after the response.
 */
export async function sendNewsletter(adminId: string, week: string, seen?: Date) {
  await requireFlag("newsletter");
  const n = await draftOf(week, seen);
  const msg = sendable(n);
  const claimed = await prisma.newsletter.updateMany({ where: { id: n.id, status: "DRAFT", updatedAt: n.updatedAt }, data: { status: "SENT", sentAt: new Date() } });
  if (claimed.count === 0) throw CHANGED();
  let created: Awaited<ReturnType<typeof createBroadcast>>;
  try {
    created = await createBroadcast(adminId, { ...msg, audience: "ALL" }, { newsletter: true });
  } catch (e) {
    // Nothing was recorded: the draft can be sent again.
    await prisma.newsletter.update({ where: { id: n.id }, data: { status: "DRAFT", sentAt: null } });
    throw e;
  }
  // The broadcast exists (and resumeBroadcasts would deliver it): the newsletter stays SENT even if this link fails.
  await prisma.newsletter.update({ where: { id: n.id }, data: { broadcastId: created.broadcast.id } }).catch((e) => console.error("[newsletter] broadcast link", e));
  return { broadcastId: created.broadcast.id, recipients: created.recipients.length };
}

/** Nothing worth sending this week (or sent by hand): the draft is set aside. `undo` brings a skipped one back. */
export async function skipNewsletter(week: string, undo = false, seen?: Date) {
  const { count } = await prisma.newsletter.updateMany({ where: { week, status: undo ? "SKIPPED" : "DRAFT", ...(seen && !undo ? { updatedAt: seen } : {}) }, data: { status: undo ? "DRAFT" : "SKIPPED" } });
  if (count === 0) throw new AppError("NOT_FOUND");
}

/** How many members a newsletter would reach right now. */
export const newsletterAudience = () =>
  prisma.user.count({ where: { deletedAt: null, bannedAt: null, emailVerifiedAt: { not: null }, newsletterOptOutAt: null, NOT: { email: { endsWith: "@onlycase.local" } } } });

const view = (n: Newsletter) => ({
  id: n.id, week: n.week, periodStart: n.periodStart, periodEnd: n.periodEnd, status: n.status, subject: n.subject, intro: n.intro, outro: n.outro,
  items: itemsOf(n).filter((i) => !i.removed), notifiedAt: n.notifiedAt, broadcastId: n.broadcastId, sentAt: n.sentAt, updatedAt: n.updatedAt,
});

/** The panel: the latest newsletters, newest week first, with how many members one would reach and whether sending is on. */
export async function listNewsletters() {
  const [rows, audience, enabled] = await Promise.all([
    prisma.newsletter.findMany({ orderBy: { periodStart: "desc" }, take: 12 }),
    newsletterAudience(),
    isEnabled("newsletter"),
  ]);
  return { newsletters: rows.map(view), audience, enabled };
}

/**
 * What the weekly Claude job needs to write a week's items: the period, each flag's state (a change behind a flag still
 * off is not visible to the members) and when it was switched during the week, and the items already in the draft.
 */
export async function newsletterContext(week: string | undefined, now = new Date()) {
  const period = week ? periodOf(week) : previousWeek(now);
  const [state, toggles, n] = await Promise.all([
    getFlags(),
    prisma.moderationLog.findMany({ where: { action: "TOGGLE_FLAG", createdAt: { gte: period.start, lt: period.end } }, orderBy: { createdAt: "asc" }, select: { targetId: true, note: true, createdAt: true } }),
    prisma.newsletter.findUnique({ where: { week: period.week } }),
  ]);
  return {
    week: period.week, periodStart: period.start, periodEnd: period.end, status: n?.status ?? null,
    flags: FLAG_KEYS.map((key) => ({
      key, label: FLAGS[key].label, description: FLAGS[key].description, enabled: state[key], internal: INTERNAL_FLAGS.has(key),
      switched: toggles.filter((t) => t.targetId === key).map((t) => ({ to: t.note, at: t.createdAt })),
    })),
    items: n ? itemsOf(n).filter((i) => !i.removed) : [],
  };
}

/**
 * Background job (every 15 minutes, flag `newsletter`): drafts the last full week once it is over, and on Monday from
 * 10:00 (Paris) emails the super admin once that it is ready. Several instances can run it: the draft is unique per week
 * and the email is claimed (notifiedAt) before it leaves.
 */
export async function runWeeklyNewsletter(now = new Date()) {
  if (!(await isEnabled("newsletter"))) return null;
  const period = previousWeek(now);
  const n = await ensureDraft(period);
  if (n.status !== "DRAFT" || n.notifiedAt || now < notifyAt(period)) return { week: n.week, notified: false };
  const claimed = await prisma.newsletter.updateMany({ where: { id: n.id, notifiedAt: null }, data: { notifiedAt: now } });
  if (claimed.count === 0) return { week: n.week, notified: false };
  await refreshAutoItems(n.week).catch((e) => console.error("[newsletter] refresh", e));
  const fresh = await prisma.newsletter.findUniqueOrThrow({ where: { id: n.id } });
  const sa = superAdminEmail();
  const admins = await prisma.user.findMany({
    where: sa ? { email: { equals: sa, mode: "insensitive" }, deletedAt: null } : { role: "ADMIN", deletedAt: null, bannedAt: null },
    select: { email: true, locale: true },
  });
  const items = itemsOf(fresh).filter((i) => !i.removed);
  const link = `${appUrl()}/#admin=mail`;
  for (const a of admins) {
    await sendMail(mails.newsletterReady(a.email, { week: fresh.week, from: fmtDay(fresh.periodStart), to: fmtDay(new Date(+fresh.periodEnd - 1)), items: items.length, included: items.filter((i) => i.include).length }, link, asLocale(a.locale)))
      .catch((e) => console.error("[newsletter] ready email", e));
  }
  return { week: n.week, notified: true };
}
