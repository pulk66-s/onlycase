import { Prisma } from "@/generated/prisma/client";
import { termsOutdated, termsVersionFor } from "@/lib/legal/company";
import { fxLevel, parseTiers } from "@/lib/rarity";
import { spendAlertLevel } from "@/lib/spend-alert";
import { asLocale } from "@/i18n/config";
import { ageCheckState } from "./age-verification";
import { prisma } from "./db";
import { mails, sendMail } from "./mail";
import { applyDueLimit, LIMIT_RAISE_DELAY_MS } from "./limit";
import { FREE_PROVIDERS } from "./draw";
import { AppError } from "./errors";
import { REMOVED_TITLE, shownPhoto, takenDownPhoto } from "./legal-hold";
import { isEnabled } from "./flags";
import { memberRules } from "./jurisdiction";
import { weeklySpendCents } from "./purchases";
import { assertStrongPassword, hashPassword, verifyPassword } from "./password";

/** Cap on the weekly limit the user can set for themselves. */
export const MAX_WEEKLY_LIMIT_CENTS = 50_000;

export async function getProfile(userId: string) {
  await applyDueLimit(prisma, userId);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const rules = await memberRules(user);
  const [spentWeek, spentTotal, purchases, byRarity, items, shards, completions] = await Promise.all([
    weeklySpendCents(prisma, userId),
    prisma.purchase.aggregate({ where: { userId, status: { in: ["PAID", "FULFILLED"] } }, _sum: { amountCents: true } }),
    prisma.purchase.count({ where: { userId, status: "FULFILLED", provider: { notIn: FREE_PROVIDERS } } }),
    prisma.opening.groupBy({ by: ["caseId", "rarity"], where: { userId }, _count: { _all: true } }),
    prisma.inventoryItem.aggregate({ where: { userId }, _count: { _all: true }, _sum: { quantity: true } }),
    prisma.shardBalance.aggregate({ where: { userId }, _sum: { balance: true } }),
    prisma.seriesCompletion.count({ where: { userId } }),
  ]);
  const ageCheck = await ageCheckState(user);
  // Rarities are specific to each collection: they are ranked by relative level (0 = most common ... 4 = rarest).
  const cases = await prisma.case.findMany({ where: { id: { in: [...new Set(byRarity.map((b) => b.caseId))] } }, select: { id: true, series: { select: { rarities: true } } } });
  const tiersByCase = new Map(cases.map((c) => [c.id, parseTiers(c.series.rarities)]));
  const countsByLevel = [0, 0, 0, 0, 0];
  let best: { label: string; color: string; level: number } | null = null;
  for (const b of byRarity) {
    const tiers = tiersByCase.get(b.caseId)!;
    const i = Math.max(0, tiers.findIndex((t) => t.key === b.rarity));
    const level = fxLevel(i, tiers.length);
    countsByLevel[level] += b._count._all;
    if (!best || level > best.level) best = { label: tiers[i].label, color: tiers[i].color, level };
  }
  const openings = countsByLevel.reduce((a, b) => a + b, 0);

  return {
    username: user.username,
    role: user.role,
    email: user.email,
    memberSince: user.createdAt,
    ageVerifiedAt: user.ageVerifiedAt,
    /** "declared": the member's country only asks for the adult box of the sign-up (rules by country, flag `jurisdictions`). */
    ageCheck: rules.ageCheck,
    /** Latest age check at the provider (null = never started); ageCheckAvailable = an age provider is configured. */
    ...ageCheck,
    emailVerifiedAt: user.emailVerifiedAt,
    /** Also true where the waiver isn't asked (outside the EU/EEA), so the app doesn't show it before a purchase. */
    withdrawalWaived: user.withdrawalWaivedAt !== null || !rules.withdrawalWaiver,
    termsOutdated: termsOutdated(user.termsVersion, user.locale),
    hasPassword: user.passwordHash !== null,
    googleLinked: user.googleId !== null,
    spendAlert: spendAlertLevel(spentWeek, user.weeklySpendLimitCents),
    spendAlertEmails: user.spendAlertEmails,
    newsletter: user.newsletterOptOutAt === null,
    selfExcludedUntil: user.selfExcludedUntil && user.selfExcludedUntil.getTime() > Date.now() ? user.selfExcludedUntil : null,
    weeklySpendLimitCents: user.weeklySpendLimitCents,
    pendingLimit: user.pendingWeeklySpendLimitCents !== null && user.pendingLimitAt ? { cents: user.pendingWeeklySpendLimitCents, effectiveAt: user.pendingLimitAt } : null,
    maxWeeklyLimitCents: MAX_WEEKLY_LIMIT_CENTS,
    weeklySpentCents: spentWeek,
    /** Onboarding tips already seen, and whether the member turned them off (src/lib/tips.ts). */
    tipsSeen: user.tipsSeen,
    tipsOff: user.tipsOff,
    stats: {
      openings,
      purchases,
      totalSpentCents: spentTotal._sum.amountCents ?? 0,
      distinctPhotos: items._count._all,
      totalPhotos: items._sum.quantity ?? 0,
      shards: shards._sum.balance ?? 0,
      completedSeries: completions,
      bestRarity: best ? { label: best.label, color: best.color } : null,
      countsByLevel,
    },
  };
}

/**
 * Spending limit: setting a first limit or lowering it applies immediately (and cancels any pending increase).
 * Raising it is accepted but only takes effect after LIMIT_RAISE_DELAY_MS, so a heat-of-the-moment decision can be reconsidered.
 */
export async function setWeeklyLimit(userId: string, cents: number | null) {
  await applyDueLimit(prisma, userId);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { weeklySpendLimitCents: true } });
  const current = user.weeklySpendLimitCents;
  if (cents === null || cents > MAX_WEEKLY_LIMIT_CENTS) throw new AppError("INVALID_LIMIT", "The limit must be between 0 and {max} €.", { max: MAX_WEEKLY_LIMIT_CENTS / 100 });
  if (current !== null && cents > current) {
    const effectiveAt = new Date(Date.now() + LIMIT_RAISE_DELAY_MS);
    await prisma.user.update({ where: { id: userId }, data: { pendingWeeklySpendLimitCents: cents, pendingLimitAt: effectiveAt } });
    return { weeklySpendLimitCents: current, pendingLimit: { cents, effectiveAt } };
  }
  await prisma.user.update({ where: { id: userId }, data: { weeklySpendLimitCents: cents, pendingWeeklySpendLimitCents: null, pendingLimitAt: null } });
  return { weeklySpendLimitCents: cents, pendingLimit: null };
}

export type Paged = { page: number; pageSize: number };
export type HistoryQuery = Partial<Paged> & { q?: string; onlyNew?: boolean; bundle?: boolean; from?: Date; to?: Date; order?: "asc" | "desc" };

const clampPage = (q: Partial<Paged>) => {
  const pageSize = Math.min(100, Math.max(5, Math.floor(q.pageSize ?? 10)));
  return { pageSize, page: Math.max(1, Math.floor(q.page ?? 1)) };
};
const dateRange = (from?: Date, to?: Date) => (from || to ? { ...(from && { gte: from }), ...(to && { lte: to }) } : undefined);

/** Openings of a user, newest first by default; searchable by photo title / number / collection, filterable by novelty, bundle and dates. */
export async function searchHistory(userId: string, query: HistoryQuery = {}) {
  const { page, pageSize } = clampPage(query);
  const q = query.q?.trim();
  const number = q && /^#?\d+$/.test(q) ? Number(q.replace("#", "")) : null;
  const where: Prisma.OpeningWhereInput = {
    userId,
    ...(query.onlyNew && { isNew: true }),
    ...(query.bundle && { purchase: { quantity: { gt: 1 } } }),
    ...(dateRange(query.from, query.to) && { createdAt: dateRange(query.from, query.to) }),
    ...(q && {
      OR: [
        { photo: { title: { contains: q, mode: "insensitive" } } },
        ...(number !== null ? [{ photo: { number } }] : []),
        { case: { name: { contains: q, mode: "insensitive" } } },
        { case: { series: { title: { contains: q, mode: "insensitive" } } } },
      ],
    }),
  };
  const [total, rows] = await Promise.all([
    prisma.opening.count({ where }),
    prisma.opening.findMany({
      where,
      orderBy: { createdAt: query.order ?? "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { photo: { select: { id: true, number: true, title: true, series: { select: { takenDownAt: true } } } }, purchase: { select: { quantity: true } }, case: { select: { name: true, series: { select: { rarities: true } } } } },
    }),
  ]);
  const takenDown = await takenDownPhoto(prisma);
  const openings = rows.map((o) => ({
    id: o.id,
    at: o.createdAt,
    rarity: (() => { const t = parseTiers(o.case.series.rarities).find((x) => x.key === o.rarity); return { label: t?.label ?? o.rarity, color: t?.color ?? "#9aa5b1" }; })(),
    photo: shownPhoto(takenDown, o.photo),
    caseName: o.case.name,
    isNew: o.isNew,
    foil: o.foil,
    shardsGained: o.shardsGained,
    nonce: o.nonce,
    bundle: o.purchase.quantity,
  }));
  return { openings, total, page, pageSize };
}

export async function getHistory(userId: string, limit = 50) {
  return (await searchHistory(userId, { pageSize: limit })).openings;
}

/** Username change: same format as at sign-up, unique. */
export async function changeUsername(userId: string, username: string) {
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) throw new AppError("INVALID_INPUT", "3 to 20 characters: letters, digits or _");
  try {
    await prisma.user.update({ where: { id: userId }, data: { username } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new AppError("USERNAME_TAKEN", "This username is already taken.");
    throw e;
  }
  return { username };
}

/**
 * Password change. An account that already has a password must give the current one; a Google-only account can add one.
 * All sessions are revoked (the caller opens a fresh one) so a stolen session does not survive the change.
 */
export async function changePassword(userId: string, input: { current?: string; password: string }) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.passwordHash && !(await verifyPassword(input.current ?? "", user.passwordHash))) {
    throw new AppError("INVALID_CREDENTIALS", "Incorrect current password.");
  }
  assertStrongPassword(input.password, user.email);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(input.password) } }),
    prisma.session.deleteMany({ where: { userId } }),
    prisma.apiToken.deleteMany({ where: { userId } }),
  ]);
}

/** Export of personal data (right to portability). */
export async function exportUserData(userId: string) {
  const [user, purchases, openings, inventory, shards, shardTx, seeds, conversations, blocks, photoReports, seriesReports, messageReports, invoices, creator] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { email: true, username: true, role: true, createdAt: true, ageVerifiedAt: true, adultDeclaredAt: true, termsAcceptedAt: true, termsVersion: true, withdrawalWaivedAt: true, firstCountry: true, lastCountry: true, weeklySpendLimitCents: true, tradingOptInAt: true, referralCode: true, referralCredits: true, referredBy: { select: { username: true } } },
    }),
    prisma.purchase.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { id: true, quantity: true, amountCents: true, currency: true, status: true, provider: true, createdAt: true, paidAt: true } }),
    prisma.opening.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { purchaseId: true, index: true, nonce: true, rarity: true, isNew: true, shardsGained: true, createdAt: true, photo: { select: { id: true, number: true, title: true, series: { select: { takenDownAt: true } } } } } }),
    prisma.inventoryItem.findMany({ where: { userId }, select: { quantity: true, source: true, firstObtainedAt: true, photo: { select: { id: true, number: true, title: true, rarity: true, series: { select: { takenDownAt: true } } } } } }),
    prisma.shardBalance.findMany({ where: { userId }, select: { balance: true, series: { select: { slug: true } } } }),
    prisma.shardTransaction.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { delta: true, reason: true, createdAt: true, series: { select: { slug: true } } } }),
    // The plain-text seed of the active server seed is never exported: it would reveal future draws.
    prisma.serverSeed.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { hash: true, clientSeed: true, nextNonce: true, revealedAt: true, createdAt: true, seed: true } }),
    prisma.conversation.findMany({
      where: { OR: [{ userId }, { creator: { userId } }] },
      orderBy: { createdAt: "asc" },
      select: {
        createdAt: true, user: { select: { username: true } }, creator: { select: { handle: true } },
        messages: { orderBy: { createdAt: "asc" }, select: { senderId: true, body: true, createdAt: true } },
      },
    }),
    prisma.userBlock.findMany({ where: { blockerId: userId }, select: { createdAt: true, blocked: { select: { username: true } } } }),
    prisma.report.findMany({ where: { reporterId: userId }, select: { reason: true, details: true, status: true, createdAt: true, photo: { select: { id: true, number: true, title: true, series: { select: { takenDownAt: true } } } } } }),
    prisma.seriesReport.findMany({ where: { reporterId: userId }, select: { reason: true, details: true, status: true, createdAt: true, series: { select: { title: true } } } }),
    prisma.messageReport.findMany({ where: { reporterId: userId }, select: { reason: true, details: true, status: true, bodySnapshot: true, createdAt: true } }),
    prisma.invoice.findMany({ where: { userId }, orderBy: { issuedAt: "asc" }, select: { number: true, issuedAt: true, description: true, quantity: true, totalCents: true, netCents: true, vatCents: true, vatRateBps: true, currency: true } }),
    prisma.creator.findUnique({
      where: { userId },
      select: {
        handle: true, displayName: true, bio: true, active: true, kycVerifiedAt: true, createdAt: true,
        series: { select: { slug: true, title: true, description: true, status: true, rightsAttestedAt: true, createdAt: true, photos: { select: { number: true, title: true, rarity: true, isBonus: true } } } },
      },
    }),
  ]);
  const [accessRequest, feedback, featureRequests, apiTokens] = await Promise.all([
    prisma.accessRequest.findFirst({ where: { userId }, select: { firstName: true, lastName: true, username: true, email: true, creator: true, message: true, status: true, createdAt: true, reviewedAt: true, usedAt: true } }),
    prisma.feedback.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { kind: true, message: true, page: true, status: true, createdAt: true } }),
    prisma.featureRequest.findMany({
      where: { userId }, orderBy: { createdAt: "asc" },
      select: { title: true, description: true, status: true, response: true, createdAt: true, attachments: { select: { name: true, size: true } } },
    }),
    prisma.apiToken.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { name: true, scopes: true, createdAt: true, lastUsedAt: true, expiresAt: true } }),
  ]);
  const [featureComments, featureVotes, favourites] = await Promise.all([
    prisma.featureComment.findMany({
      where: { userId, deletedAt: null }, orderBy: { createdAt: "asc" },
      select: { body: true, createdAt: true, request: { select: { title: true } } },
    }),
    prisma.featureVote.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { value: true, createdAt: true, request: { select: { title: true } } } }),
    prisma.favourite.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { caseId: "asc" }], select: { createdAt: true, case: { select: { slug: true, name: true } } } }),
  ]);
  // DSA: notices this member filed, statements of reasons about them, and their complaints (on either).
  const [noticesFiled, statements, complaints, dsaOn] = await Promise.all([
    prisma.notice.findMany({
      where: { OR: [{ notifierId: userId }, { notifierEmail: user.email.toLowerCase() }] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, reason: true, targetLabel: true, location: true, explanation: true, notifierName: true, notifierEmail: true, status: true, decision: true, createdAt: true, resolvedAt: true },
    }),
    prisma.statement.findMany({
      where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, decision: true, targetLabel: true, ground: true, clause: true, facts: true, createdAt: true },
    }),
    prisma.complaint.findMany({
      where: { OR: [{ statement: { userId } }, { notice: { OR: [{ notifierId: userId }, { notifierEmail: user.email.toLowerCase() }] } }] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { statementId: true, noticeId: true, body: true, status: true, outcomeNote: true, createdAt: true, resolvedAt: true },
    }),
    isEnabled("dsa"),
  ]);
  const trades = await prisma.tradeOffer.findMany({
    where: { OR: [{ senderId: userId }, { recipientId: userId }] },
    orderBy: { createdAt: "asc" },
    select: {
      senderId: true, status: true, createdAt: true, closedAt: true, sender: { select: { username: true } }, recipient: { select: { username: true } },
      items: { select: { fromSender: true, photo: { select: { id: true, number: true, title: true, series: { select: { slug: true, takenDownAt: true } } } } } },
    },
  });
  // Exports never carry the title of a photo taken down (src/server/legal.ts), nor what a taken-down account wrote.
  const takenDown = await takenDownPhoto(prisma);
  const silenced = new Set((await prisma.user.findMany({ where: { takenDownAt: { not: null }, id: { in: [...new Set(conversations.flatMap((c) => c.messages.map((m) => m.senderId)))] } }, select: { id: true } })).map((u) => u.id));
  return {
    exportedAt: new Date().toISOString(),
    user,
    purchases,
    openings: openings.map(({ photo, ...o }) => ({ ...o, photo: shownPhoto(takenDown, photo) })),
    inventory: inventory.map(({ photo, ...i }) => ({ ...i, photo: { ...shownPhoto(takenDown, photo), rarity: photo.rarity } })),
    shardBalances: shards,
    shardTransactions: shardTx,
    fairnessSeeds: seeds.map(({ seed, ...s }) => ({ ...s, serverSeed: s.revealedAt ? seed : null })),
    conversations: conversations.map((c) => ({
      with: c.user.username === user.username ? c.creator.handle : c.user.username,
      startedAt: c.createdAt,
      messages: c.messages.map((m) => ({ from: m.senderId === userId ? "me" : "them", body: silenced.has(m.senderId) ? REMOVED_TITLE : m.body, at: m.createdAt })),
    })),
    blockedUsers: blocks.map((b) => ({ username: b.blocked.username, at: b.createdAt })),
    reportsFiled: { photos: photoReports.map(({ photo, ...r }) => ({ ...r, photo: shownPhoto(takenDown, photo) })), collections: seriesReports, messages: messageReports },
    invoices,
    creator,
    betaAccessRequest: accessRequest,
    feedback,
    featureRequests,
    featureComments: featureComments.map((c) => ({ request: c.request.title, body: c.body, createdAt: c.createdAt })),
    featureVotes: featureVotes.map((v) => ({ request: v.request.title, value: v.value, createdAt: v.createdAt })),
    favourites: favourites.map((f) => ({ case: f.case.slug, name: f.case.name, createdAt: f.createdAt })),
    apiTokens,
    trades: trades.map((t) => {
      const sent = t.senderId === userId;
      const photo = (i: (typeof t.items)[number]) => ({ series: i.photo.series.slug, ...shownPhoto(takenDown, i.photo) });
      return {
        with: sent ? t.recipient.username : t.sender.username, sentByMe: sent, status: t.status, createdAt: t.createdAt, closedAt: t.closedAt,
        gave: t.items.filter((i) => i.fromSender === sent).map(photo), got: t.items.filter((i) => i.fromSender !== sent).map(photo),
      };
    }),
    // DSA section: with the dsa flag on, or whenever there is something to export (always for data that exists).
    ...(dsaOn || noticesFiled.length || statements.length || complaints.length
      ? {
        dsa: {
          noticesFiled,
          statementsReceived: statements,
          complaints: complaints.map(({ statementId, noticeId, ...c }) => ({ ...c, decisionRef: statementId ?? noticeId })),
        },
      }
      : {}),
  };
}

/** Durations offered for self-exclusion, in days. */
export const SELF_EXCLUSION_DAYS = [7, 30, 90, 180] as const;

/**
 * Self-exclusion: blocks purchases and crafts for the chosen period. It cannot be lifted early; choosing a longer
 * period extends it, a shorter one is refused. Browsing, the collection, data export and account deletion stay available.
 */
export async function selfExclude(userId: string, days: number) {
  if (!(SELF_EXCLUSION_DAYS as readonly number[]).includes(days)) throw new AppError("INVALID_INPUT", "Choose one of the proposed durations.");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { selfExcludedUntil: true, email: true, locale: true } });
  const until = new Date(Date.now() + days * 86_400_000);
  if (user.selfExcludedUntil && user.selfExcludedUntil.getTime() > until.getTime()) {
    throw new AppError("INVALID_INPUT", "You are already excluded for longer. An exclusion cannot be shortened.");
  }
  await prisma.user.update({ where: { id: userId }, data: { selfExcludedUntil: until, pendingWeeklySpendLimitCents: null, pendingLimitAt: null } });
  // The confirmation is a courtesy: a mail failure must not undo the exclusion.
  await sendMail(mails.selfExclusion(user.email, until, asLocale(user.locale))).catch((e) => console.error("self-exclusion mail failed", e));
  return { selfExcludedUntil: until };
}

/** Records the express request for immediate delivery and the waiver of the right of withdrawal (kept as proof). */
export async function waiveWithdrawal(userId: string) {
  await prisma.user.update({ where: { id: userId }, data: { withdrawalWaivedAt: new Date() } });
}

/** Records that the user accepted the current version of the legal texts (re-consent after an update). */
export async function acceptCurrentTerms(userId: string) {
  const { locale } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { locale: true } });
  await prisma.user.update({ where: { id: userId }, data: { termsAcceptedAt: new Date(), termsVersion: termsVersionFor(locale) } });
}

export async function setSpendAlertEmails(userId: string, enabled: boolean) {
  await prisma.user.update({ where: { id: userId }, data: { spendAlertEmails: enabled } });
}
