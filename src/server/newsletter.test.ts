import { beforeEach, describe, expect, it, vi } from "vitest";
import { notifyAt, previousWeek, weekContaining } from "@/lib/newsletter-week";
import { resetDb } from "../../test/db";
import { deliverBroadcast } from "./broadcasts";
import { prisma } from "./db";
import { recordEmail } from "./email-log";
import { setFlag } from "./flags";
import {
  collectAutoItems, ensureDraft, listNewsletters, mergeItems, newsletterContext, prepareNewsletter, pushNewsletterItems, runWeeklyNewsletter,
  saveNewsletter, sendNewsletter, sendNewsletterTest, skipNewsletter, type NewsletterItem,
} from "./newsletter";
import { setNewsletterSubscription, unsubscribeToken, unsubscribeUrl, verifyUnsubscribeToken } from "./newsletter-unsubscribe";

type Sent = { to: string; kind: string; subject: string; text: string; html?: string; headers?: Record<string, string> };
const sent = vi.hoisted(() => [] as Sent[]);
vi.mock("./mail", async (orig) => ({
  ...(await orig<typeof import("./mail")>()),
  sendMail: vi.fn(async (m: Sent) => {
    await recordEmail({ to: m.to, kind: m.kind, subject: m.subject, status: "SENT" });
    sent.push(m);
  }),
}));

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
});

const verified = new Date();
const member = (username: string, extra: Record<string, unknown> = {}) =>
  prisma.user.create({ data: { email: `${username}@x.fr`, username, emailVerifiedAt: verified, ...extra } });

const item = (over: Partial<NewsletterItem>): NewsletterItem => ({
  id: over.id ?? Math.random().toString(36).slice(2), kind: "feature", title: "T", body: "", include: true, source: "claude", ref: null, note: "", edited: false, ...over,
});

describe("automatic items", () => {
  it("propose the member-facing flags switched on during the week (and still on) and the feature requests shipped", async () => {
    const boss = await member("boss", { role: "ADMIN" });
    const alice = await member("alice");
    await setFlag(boss.id, "combat", true);
    await setFlag(boss.id, "foils", false); // a switch off is no news
    await setFlag(boss.id, "loginAlerts", true);
    await setFlag(boss.id, "loginAlerts", false); // on then off again: left out
    await setFlag(boss.id, "retentionPurge", true); // internal: left out
    const shipped = await prisma.featureRequest.create({ data: { userId: alice.id, title: "Dark mode", description: "…", status: "SHIPPED", statusChangedAt: new Date(), response: "It's there!" } });
    await prisma.featureRequest.create({ data: { userId: alice.id, title: "Later", description: "…", status: "IN_PROGRESS", statusChangedAt: new Date() } });

    const items = await collectAutoItems(weekContaining(new Date()));
    expect(items.map((i) => [i.source, i.ref, i.kind, i.title, i.body, i.include])).toEqual([
      ["flag", "flag:combat", "feature", "Card combat", "", true],
      ["feature-request", `fr:${shipped.id}`, "idea", "Dark mode", "It's there!", true],
    ]);
    expect(items[0].note).toContain("combat");
    expect(items[1].note).toContain("@alice");
    // Another week sees none of it.
    expect(await collectAutoItems(previousWeek(new Date()))).toEqual([]);
  });
});

describe("merging items", () => {
  it("never touches an edited item, replaces an unedited one with the same ref, and drops the replaced source's leftovers", () => {
    const current = [
      item({ id: "a", source: "flag", ref: "flag:combat", title: "Card combat" }),
      item({ id: "b", source: "claude", ref: "pr:1", title: "Old 1" }),
      item({ id: "c", source: "claude", ref: "pr:2", title: "Mine", edited: true }),
      item({ id: "d", source: "manual", title: "Hand", edited: true }),
    ];
    const incoming = [
      item({ id: "x", source: "claude", ref: "flag:combat", title: "Combats de cartes" }),
      item({ id: "y", source: "claude", ref: "pr:2", title: "Rewritten" }),
      item({ id: "z", source: "claude", ref: "pr:3", title: "New" }),
    ];
    const merged = mergeItems(current, incoming, "claude");
    expect(merged.map((i) => [i.id, i.title])).toEqual([["a", "Combats de cartes"], ["c", "Mine"], ["d", "Hand"], ["z", "New"]]);
  });
});

describe("the draft", () => {
  it("takes the Claude job's items, replaces them on the next push, and keeps what the super admin edited", async () => {
    const now = new Date();
    const first = await pushNewsletterItems({ items: [{ kind: "feature", title: "Combat", body: "Jouez vos cartes", ref: "pr:10" }, { kind: "fix", title: "Bug", ref: "pr:11" }] }, now);
    expect(first).toEqual({ week: previousWeek(now).week, items: 2 });

    const n = (await listNewsletters()).newsletters[0];
    const [combat, bug] = n.items;
    expect(combat).toMatchObject({ source: "claude", edited: false, include: true });
    // The super admin rewrites the fix and adds one by hand; the untouched item stays unedited.
    await saveNewsletter({ week: n.week, updatedAt: n.updatedAt, subject: "Cette semaine", intro: "Salut {username}", outro: "", items: [combat, { ...bug, title: "Bug corrigé" }, { kind: "improvement", title: "À la main", include: true }] });
    const saved = (await listNewsletters()).newsletters[0];
    expect(saved.items.map((i) => [i.title, i.source, i.edited])).toEqual([["Combat", "claude", false], ["Bug corrigé", "claude", true], ["À la main", "manual", true]]);

    await pushNewsletterItems({ week: n.week, items: [{ kind: "fix", title: "Bug (v2)", ref: "pr:11" }, { kind: "feature", title: "Autre", ref: "pr:12" }] });
    const again = (await listNewsletters()).newsletters[0];
    expect(again.items.map((i) => i.title)).toEqual(["Bug corrigé", "À la main", "Autre"]);
    expect(again.subject).toBe("Cette semaine");
  });

  it("is drafted once per week, and prepares the week under way on demand", async () => {
    const period = previousWeek(new Date());
    const [a, b] = await Promise.all([ensureDraft(period), ensureDraft(period)]);
    expect(a.id).toBe(b.id);
    const current = await prepareNewsletter("current");
    expect(current.week).toBe(weekContaining(new Date()).week);
    expect(await prisma.newsletter.count()).toBe(2);
  });

  it("gives the Claude job the flags and what was switched during the week", async () => {
    const boss = await member("boss", { role: "ADMIN" });
    await setFlag(boss.id, "combat", true);
    const ctx = await newsletterContext(weekContaining(new Date()).week);
    const combat = ctx.flags.find((f) => f.key === "combat")!;
    expect(combat).toMatchObject({ enabled: true, internal: false });
    expect(combat.switched.map((s) => s.to)).toEqual(["on"]);
    expect(ctx.flags.find((f) => f.key === "retentionPurge")!.internal).toBe(true);
    expect(ctx.status).toBeNull();
  });
});

describe("sending", () => {
  async function ready() {
    const boss = await member("boss", { role: "ADMIN", locale: "fr" });
    const alice = await member("alice");
    const bob = await member("bob");
    const carol = await member("carol", { newsletterOptOutAt: new Date() });
    await member("demo", { email: "demo@onlycase.local" });
    const { week } = await pushNewsletterItems({ items: [{ kind: "feature", title: "Combat de cartes", body: "Affrontez trois dresseurs : https://onlycase.fr/#combat", ref: "pr:1" }, { kind: "fix", title: "Brouillon", include: false, ref: "pr:2" }] });
    return { boss, alice, bob, carol, week };
  }

  it("is refused while the flag is off", async () => {
    const { boss, week } = await ready();
    await expect(sendNewsletter(boss.id, week)).rejects.toMatchObject({ code: "FEATURE_DISABLED" });
    expect((await prisma.newsletter.findUniqueOrThrow({ where: { week } })).status).toBe("DRAFT");
  });

  it("goes to every reachable member who didn't unsubscribe, once, with their own unsubscribe link", async () => {
    const { boss, alice, bob, week } = await ready();
    await setFlag(boss.id, "newsletter", true);
    const r = await sendNewsletter(boss.id, week);
    expect(r.recipients).toBe(3); // boss, alice, bob: not carol (unsubscribed), not the demo account
    await expect(sendNewsletter(boss.id, week)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await prisma.newsletter.findUniqueOrThrow({ where: { week } })).toMatchObject({ status: "SENT", broadcastId: r.broadcastId });
    expect(await prisma.broadcast.findUniqueOrThrow({ where: { id: r.broadcastId } })).toMatchObject({ newsletter: true, html: true, audience: "ALL" });

    // Bob unsubscribes before his copy leaves: he is skipped.
    await setNewsletterSubscription(bob.id, false);
    expect(await deliverBroadcast(r.broadcastId)).toEqual({ sent: 2, failed: 1, finished: true });
    expect(sent.map((m) => m.to).sort()).toEqual(["alice@x.fr", "boss@x.fr"]);
    const copy = sent.find((m) => m.to === "alice@x.fr")!;
    expect(copy.subject).toBe("Les nouveautés OnlyCase de la semaine");
    expect(copy.html).toContain("Combat de cartes");
    expect(copy.html).not.toContain("Brouillon"); // unticked
    expect(copy.html).toContain("Bonjour alice");
    expect(copy.html).toContain('<a href="https://onlycase.fr/#combat"');
    const link = unsubscribeUrl(alice.id);
    expect(copy.html).toContain(link.replaceAll("&", "&amp;"));
    expect(copy.text).toContain(link);
    expect(copy.text).not.toContain("You receive this email because you have an OnlyCase account:"); // one footer, the newsletter's own
    expect(copy.headers).toEqual({ "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  });

  it("needs a ticked item, and a test goes to the super admin only", async () => {
    const { boss, week } = await ready();
    const n = (await listNewsletters()).newsletters[0];
    await saveNewsletter({ week, updatedAt: n.updatedAt, subject: n.subject, intro: n.intro, outro: n.outro, items: n.items.map((i) => ({ ...i, include: false })) });
    await setFlag(boss.id, "newsletter", true);
    await expect(sendNewsletter(boss.id, week)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(sendNewsletterTest(boss, week)).rejects.toMatchObject({ code: "INVALID_INPUT" });

    const n2 = (await listNewsletters()).newsletters[0];
    await saveNewsletter({ week, updatedAt: n2.updatedAt, subject: n.subject, intro: n.intro, outro: n.outro, items: n.items });
    await sendNewsletterTest(boss, week);
    expect(sent.map((m) => [m.to, m.kind, m.subject])).toEqual([["boss@x.fr", "BROADCAST_TEST", "[Test] Les nouveautés OnlyCase de la semaine"]]);
    expect(await prisma.broadcast.count()).toBe(0);
  });

  it("refuses a save or a send made on a version the Claude job changed since", async () => {
    const { boss, week } = await ready();
    await setFlag(boss.id, "newsletter", true);
    const seen = (await listNewsletters()).newsletters[0];
    await pushNewsletterItems({ week, items: [{ kind: "feature", title: "Pas relu", ref: "pr:99" }] });
    await expect(saveNewsletter({ week, updatedAt: seen.updatedAt, subject: seen.subject, intro: seen.intro, outro: seen.outro, items: seen.items }))
      .rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(sendNewsletter(boss.id, week, seen.updatedAt)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect((await prisma.newsletter.findUniqueOrThrow({ where: { week } })).status).toBe("DRAFT");
    const fresh = (await listNewsletters()).newsletters[0];
    expect((await sendNewsletter(boss.id, week, fresh.updatedAt)).recipients).toBe(3);
  });

  it("never brings back an item the super admin deleted", async () => {
    const { week } = await ready();
    const n = (await listNewsletters()).newsletters[0];
    const [kept, deleted] = n.items;
    await saveNewsletter({ week, updatedAt: n.updatedAt, subject: n.subject, intro: n.intro, outro: n.outro, items: [kept] });
    await pushNewsletterItems({ week, items: [{ kind: kept.kind, title: kept.title, ref: kept.ref }, { kind: deleted.kind, title: deleted.title, ref: deleted.ref }, { kind: "fix", title: "Nouveau", ref: "pr:7" }] });
    const after = (await listNewsletters()).newsletters[0];
    expect(after.items.map((i) => i.title)).toEqual([kept.title, "Nouveau"]);
  });

  it("can skip a week, and bring it back", async () => {
    const { boss, week } = await ready();
    await skipNewsletter(week);
    await setFlag(boss.id, "newsletter", true);
    await expect(sendNewsletter(boss.id, week)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(pushNewsletterItems({ week, items: [] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await skipNewsletter(week, true);
    expect((await sendNewsletter(boss.id, week)).recipients).toBe(3);
  });
});

describe("the weekly job", () => {
  it("does nothing while the flag is off", async () => {
    expect(await runWeeklyNewsletter()).toBeNull();
    expect(await prisma.newsletter.count()).toBe(0);
  });

  it("drafts last week, then on Monday from 10:00 (Paris) emails the admin once", async () => {
    const boss = await member("boss", { role: "ADMIN", locale: "fr" });
    await setFlag(boss.id, "newsletter", true);
    const due = notifyAt(previousWeek(new Date()));
    const monday = new Date(+due - 2 * 3_600_000); // 08:00 on Monday
    expect(await runWeeklyNewsletter(monday)).toMatchObject({ notified: false });
    expect(await prisma.newsletter.count()).toBe(1);
    expect(sent).toEqual([]);

    const after = new Date(+due + 60_000);
    expect(await runWeeklyNewsletter(after)).toMatchObject({ notified: true });
    expect(await runWeeklyNewsletter(new Date(+after + 900_000))).toMatchObject({ notified: false });
    expect(sent.map((m) => [m.to, m.kind])).toEqual([["boss@x.fr", "NEWSLETTER_READY"]]);
    expect(sent[0].subject).toContain(previousWeek(after).week);
    expect(sent[0].text).toContain("/#admin=mail");
  });
});

describe("unsubscribing", () => {
  it("uses a signed link that only stands for its member", async () => {
    const alice = await member("alice");
    const token = unsubscribeToken(alice.id)!;
    expect(verifyUnsubscribeToken(token)).toBe(alice.id);
    expect(() => verifyUnsubscribeToken(`someone-else.${token.split(".")[1]}`)).toThrow();
    expect(() => verifyUnsubscribeToken(`${token}x`)).toThrow();
    expect(() => verifyUnsubscribeToken("")).toThrow();

    await setNewsletterSubscription(alice.id, false);
    const first = (await prisma.user.findUniqueOrThrow({ where: { id: alice.id } })).newsletterOptOutAt;
    expect(first).not.toBeNull();
    await setNewsletterSubscription(alice.id, false);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: alice.id } })).newsletterOptOutAt).toEqual(first);
    await setNewsletterSubscription(alice.id, true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: alice.id } })).newsletterOptOutAt).toBeNull();
  });
});
