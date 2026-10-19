import type { Prisma, TradeStatus } from "@/generated/prisma/client";
import { mediaKindOf } from "@/lib/media";
import { parseTiers } from "@/lib/rarity";
import { completeSeriesIfDone, photoImageUrl } from "./collection";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { assertAgeVerified, isEnabled } from "./flags";
import { rateLimit } from "./ratelimit";

/**
 * Trading: members swap spare copies (duplicates) with each other, photos for photos.
 *
 * Guardrails, so trading stays a collecting feature and never becomes a market:
 * - only spare copies move: a member always keeps at least one copy of every photo, so a trade never undoes progress;
 * - both sides give something (no gifts), at most MAX_PER_SIDE photos each, no money and no shards;
 * - bonus photos, photos taken down and collections that are not public can't be traded;
 * - both members must have opted in, be verified adults, not be banned and not have blocked each other;
 * - an offer expires after OFFER_DAYS; everything is checked again, atomically, when it is accepted.
 */
export const MAX_PER_SIDE = 5;
export const OFFER_DAYS = 7;
export const MAX_PENDING_SENT = 10;
/** Collections whose photos can change hands (a suspended, draft or in-review collection can't). */
const TRADABLE_SERIES = ["LIVE", "ARCHIVED"] as const;

const tradablePhoto = { isBonus: false, hiddenAt: null, pendingAt: null, series: { status: { in: [...TRADABLE_SERIES] } } } satisfies Prisma.PhotoWhereInput;
/** Members who can take part in a trade right now (verified age only while the `ageVerification` flag is on). */
async function activeTrader(): Promise<Prisma.UserWhereInput> {
  const base = { tradingOptInAt: { not: null }, bannedAt: null, deletedAt: null } satisfies Prisma.UserWhereInput;
  return (await isEnabled("ageVerification")) ? { ...base, ageVerifiedAt: { not: null } } : base;
}

const photoSelect = { id: true, number: true, title: true, rarity: true, storageKey: true, series: { select: { slug: true, title: true, rarities: true } } } as const;
type PhotoRow = Prisma.PhotoGetPayload<{ select: typeof photoSelect }>;

/** What a member sees of a photo: its label, and its media (thumbnail and full size) only if they own it themselves. */
function photoView(p: PhotoRow, viewerOwns: boolean) {
  const tier = parseTiers(p.series.rarities).find((t) => t.key === p.rarity);
  const kind = mediaKindOf(p.storageKey);
  return {
    id: p.id, number: p.number, title: p.title, kind,
    rarity: { label: tier?.label ?? p.rarity, color: tier?.color ?? "#9aa5b1" },
    series: { slug: p.series.slug, title: p.series.title },
    thumbUrl: viewerOwns && kind === "image" ? `${photoImageUrl(p.id)}?size=thumb` : null,
    imageUrl: viewerOwns ? photoImageUrl(p.id) : null,
  };
}
export type TradePhoto = ReturnType<typeof photoView>;

async function quantities(userId: string, photoIds: string[]) {
  const rows = await prisma.inventoryItem.findMany({ where: { userId, photoId: { in: photoIds } }, select: { photoId: true, quantity: true } });
  return new Map(rows.map((r) => [r.photoId, r.quantity]));
}

async function blockedBetween(a: string, b: string) {
  return (await prisma.userBlock.count({ where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] } })) > 0;
}

async function requireTrader(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { tradingOptInAt: true, ageVerifiedAt: true } });
  if (!u) throw new AppError("UNAUTHENTICATED");
  await assertAgeVerified(u.ageVerifiedAt);
  if (!u.tradingOptInAt) throw new AppError("TRADING_OPT_IN_REQUIRED", "Turn trading on first.");
}

/* ---------- Opt-in ---------- */

/** Turning trading off withdraws every open offer, sent or received. */
export async function setTradingOptIn(userId: string, on: boolean) {
  await prisma.$transaction(async (tx) => {
    const u = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { tradingOptInAt: true, ageVerifiedAt: true } });
    if (on) await assertAgeVerified(u.ageVerifiedAt);
    if (on === (u.tradingOptInAt !== null)) return;
    await tx.user.update({ where: { id: userId }, data: { tradingOptInAt: on ? new Date() : null } });
    if (!on) await closeOpenTrades(tx, userId);
  });
}

/** Withdraws a member's open offers, sent and received (trading off, ban, account deletion). */
export async function closeOpenTrades(tx: Pick<Tx, "tradeOffer">, userId: string) {
  await tx.tradeOffer.updateMany({
    where: { status: "PENDING", OR: [{ senderId: userId }, { recipientId: userId }] },
    data: { status: "CANCELLED", closedAt: new Date() },
  });
}

/* ---------- Finding a partner ---------- */

export const PARTNER_LIMIT = 20;

/**
 * Members who can trade with me in a collection, best matches first: those with spare copies of photos I'm missing,
 * then those missing photos I have spares of. For each: their spares, and my spares they don't have.
 */
export async function findPartners(userId: string, seriesSlug: string) {
  await requireTrader(userId);
  const series = await prisma.series.findUnique({ where: { slug: seriesSlug }, select: { id: true, status: true } });
  if (!series || !(TRADABLE_SERIES as readonly string[]).includes(series.status)) throw new AppError("NOT_FOUND");

  const photos = await prisma.photo.findMany({ where: { seriesId: series.id, ...tradablePhoto }, select: photoSelect, orderBy: { number: "asc" } });
  const photoIds = photos.map((p) => p.id);
  const mine = await quantities(userId, photoIds);
  const mySpares = photos.filter((p) => (mine.get(p.id) ?? 0) >= 2);

  const blocks = await prisma.userBlock.findMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] }, select: { blockerId: true, blockedId: true } });
  const excluded = [userId, ...blocks.map((b) => (b.blockerId === userId ? b.blockedId : b.blockerId))];
  // Everything other traders own in this collection (their spares, and what they lack).
  const rows = await prisma.inventoryItem.findMany({
    where: { photoId: { in: photoIds }, userId: { notIn: excluded }, user: await activeTrader() },
    select: { userId: true, photoId: true, quantity: true, user: { select: { username: true } } },
  });
  const byUser = new Map<string, { username: string; qty: Map<string, number> }>();
  for (const r of rows) {
    const u = byUser.get(r.userId) ?? { username: r.user.username, qty: new Map() };
    u.qty.set(r.photoId, r.quantity);
    byUser.set(r.userId, u);
  }

  const partners = [...byUser.values()].flatMap((u) => {
    const theirSpares = photos.filter((p) => (u.qty.get(p.id) ?? 0) >= 2);
    if (theirSpares.length === 0) return [];
    const forThem = mySpares.filter((p) => !u.qty.has(p.id));
    const forMe = theirSpares.filter((p) => !mine.has(p.id));
    return [{
      score: [forMe.length, forThem.length] as const,
      partner: {
        username: u.username,
        theirSpares: theirSpares.map((p) => ({ ...photoView(p, mine.has(p.id)), missingForMe: !mine.has(p.id) })),
        mySpares: mySpares.map((p) => ({ ...photoView(p, true), missingForThem: !u.qty.has(p.id) })),
      },
    }];
  });
  partners.sort((a, b) => b.score[0] - a.score[0] || b.score[1] - a.score[1] || a.partner.username.localeCompare(b.partner.username));
  return {
    mySpareCount: mySpares.length,
    partners: partners.slice(0, PARTNER_LIMIT).map((x) => x.partner),
  };
}

/* ---------- Offers ---------- */

const uniq = (ids: string[]) => [...new Set(ids)];

/** Sends an offer: my spare copies `give` for the recipient's spare copies `take`. */
export async function createOffer(senderId: string, input: { to: string; give: string[]; take: string[] }) {
  await requireTrader(senderId);
  const give = uniq(input.give), take = uniq(input.take);
  if (give.length === 0 || take.length === 0) throw new AppError("INVALID_INPUT", "A trade needs at least one photo on each side.");
  if (give.length > MAX_PER_SIDE || take.length > MAX_PER_SIDE) throw new AppError("INVALID_INPUT", "At most {max} photos on each side.", { max: MAX_PER_SIDE });
  if (give.some((id) => take.includes(id))) throw new AppError("INVALID_INPUT", "The same photo can't be on both sides.");

  const recipient = await prisma.user.findFirst({ where: { username: { equals: input.to.trim(), mode: "insensitive" }, ...(await activeTrader()) }, select: { id: true } });
  // Same answer for an unknown member, one who doesn't trade and one who blocked me.
  if (!recipient || recipient.id === senderId || (await blockedBetween(senderId, recipient.id))) throw new AppError("NOT_FOUND", "This member isn't trading.");

  const photos = await prisma.photo.count({ where: { id: { in: [...give, ...take] }, ...tradablePhoto } });
  if (photos !== give.length + take.length) throw new AppError("TRADE_UNAVAILABLE", "One of these photos can't be traded.");
  const [mine, theirs] = await Promise.all([quantities(senderId, give), quantities(recipient.id, take)]);
  if (give.some((id) => (mine.get(id) ?? 0) < 2)) throw new AppError("TRADE_UNAVAILABLE", "You can only trade your spare copies.");
  if (take.some((id) => (theirs.get(id) ?? 0) < 2)) throw new AppError("TRADE_UNAVAILABLE", "This member no longer has a spare copy of one of these photos.");

  const pending = await prisma.tradeOffer.count({ where: { senderId, status: "PENDING", expiresAt: { gt: new Date() } } });
  if (pending >= MAX_PENDING_SENT) throw new AppError("INVALID_INPUT", "You already have {max} offers waiting for an answer.", { max: MAX_PENDING_SENT });
  await rateLimit(`trade-offer:${senderId}`, 30, 3_600_000);

  const offer = await prisma.tradeOffer.create({
    data: {
      senderId, recipientId: recipient.id, expiresAt: new Date(Date.now() + OFFER_DAYS * 86_400_000),
      items: { create: [...give.map((photoId) => ({ photoId, fromSender: true })), ...take.map((photoId) => ({ photoId, fromSender: false }))] },
    },
  });
  return { id: offer.id };
}

/** Moves one spare copy. Throws (rolling the whole trade back) if the giver no longer has a spare. */
async function moveCopy(tx: Tx, fromId: string, toId: string, photoId: string, now: Date) {
  const taken = await tx.inventoryItem.updateMany({ where: { userId: fromId, photoId, quantity: { gte: 2 } }, data: { quantity: { decrement: 1 } } });
  if (taken.count !== 1) throw new AppError("TRADE_UNAVAILABLE", "A spare copy in this offer is no longer available.");
  await tx.inventoryItem.upsert({
    where: { userId_photoId: { userId: toId, photoId } },
    create: { userId: toId, photoId, quantity: 1, source: "TRADE", firstObtainedAt: now },
    update: { quantity: { increment: 1 } },
  });
}

/**
 * Accepts an offer (recipient only). Everything is checked again and moved in one transaction: either every copy changes
 * hands or none does. If a copy is gone, the offer is closed as UNAVAILABLE.
 */
export async function acceptOffer(userId: string, tradeId: string) {
  await requireTrader(userId);
  await rateLimit(`trade-accept:${userId}`, 50, 86_400_000);
  try {
    return await prisma.$transaction(async (tx) => {
      const now = new Date();
      // Claiming the offer first: two accepts of the same offer can't both go through.
      const claimed = await tx.tradeOffer.updateMany({ where: { id: tradeId, recipientId: userId, status: "PENDING", expiresAt: { gt: now } }, data: { status: "ACCEPTED", closedAt: now } });
      if (claimed.count !== 1) throw new AppError("NOT_FOUND", "This offer is no longer open.");
      const offer = await tx.tradeOffer.findUniqueOrThrow({
        where: { id: tradeId },
        include: { items: { include: { photo: { select: { seriesId: true, isBonus: true, hiddenAt: true, series: { select: { status: true } } } } } } },
      });
      const sender = await tx.user.findFirst({ where: { id: offer.senderId, ...(await activeTrader()) }, select: { id: true } });
      if (!sender || (await blockedBetween(offer.senderId, userId))) throw new AppError("TRADE_UNAVAILABLE", "This member isn't trading anymore.");
      for (const it of offer.items) {
        const p = it.photo;
        if (p.isBonus || p.hiddenAt || !(TRADABLE_SERIES as readonly string[]).includes(p.series.status)) throw new AppError("TRADE_UNAVAILABLE", "One of these photos can't be traded anymore.");
        if (it.fromSender) await moveCopy(tx, offer.senderId, userId, it.photoId, now);
        else await moveCopy(tx, userId, offer.senderId, it.photoId, now);
      }
      // A received photo can complete a collection (and unlock its bonus photos), for either member.
      const completed: string[] = [];
      for (const [receiver, fromSender] of [[userId, true], [offer.senderId, false]] as const) {
        for (const seriesId of new Set(offer.items.filter((i) => i.fromSender === fromSender).map((i) => i.photo.seriesId))) {
          if ((await completeSeriesIfDone(tx, receiver, seriesId, now)) && receiver === userId) completed.push(seriesId);
        }
      }
      return { ok: true, completedSeries: completed.length };
    });
  } catch (e) {
    if (e instanceof AppError && e.code === "TRADE_UNAVAILABLE") {
      await prisma.tradeOffer.updateMany({ where: { id: tradeId, recipientId: userId, status: "PENDING" }, data: { status: "UNAVAILABLE", closedAt: new Date() } });
    }
    throw e;
  }
}

/** Declines (recipient) or withdraws (sender) an open offer. */
export async function closeOffer(userId: string, tradeId: string, action: "decline" | "cancel") {
  const where = action === "decline" ? { recipientId: userId } : { senderId: userId };
  const status: TradeStatus = action === "decline" ? "DECLINED" : "CANCELLED";
  const done = await prisma.tradeOffer.updateMany({ where: { id: tradeId, status: "PENDING", ...where }, data: { status, closedAt: new Date() } });
  if (done.count !== 1) throw new AppError("NOT_FOUND", "This offer is no longer open.");
}

/* ---------- Listing ---------- */

export const HISTORY_LIMIT = 30;

/** My trading page: whether I trade, offers received and sent (with whether they can still go through), recent history. */
export async function listTrades(userId: string) {
  const me = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { tradingOptInAt: true, ageVerifiedAt: true } });
  const include = {
    sender: { select: { username: true } }, recipient: { select: { username: true } },
    items: { include: { photo: { select: { ...photoSelect, isBonus: true, hiddenAt: true, series: { select: { ...photoSelect.series.select, status: true } } } } } },
  } as const;
  const mineWhere = { OR: [{ senderId: userId }, { recipientId: userId }] };
  const now = new Date();
  const [open, closed] = await Promise.all([
    prisma.tradeOffer.findMany({ where: { ...mineWhere, status: "PENDING", expiresAt: { gt: now } }, include, orderBy: { createdAt: "desc" } }),
    prisma.tradeOffer.findMany({ where: { AND: [mineWhere, { OR: [{ status: { not: "PENDING" } }, { expiresAt: { lte: now } }] }] }, include, orderBy: { createdAt: "desc" }, take: HISTORY_LIMIT }),
  ]);

  const photoIds = uniq([...open, ...closed].flatMap((o) => o.items.map((i) => i.photoId)));
  const userIds = uniq(open.flatMap((o) => [o.senderId, o.recipientId]));
  const inv = await prisma.inventoryItem.findMany({ where: { userId: { in: uniq([userId, ...userIds]) }, photoId: { in: photoIds } }, select: { userId: true, photoId: true, quantity: true } });
  const qty = (u: string, p: string) => inv.find((r) => r.userId === u && r.photoId === p)?.quantity ?? 0;
  const owns = (p: string) => qty(userId, p) > 0;

  const view = (o: (typeof open)[number]) => {
    const sent = o.senderId === userId;
    const giver = (fromSender: boolean) => (fromSender ? o.senderId : o.recipientId);
    const pending = o.status === "PENDING" && o.expiresAt > now;
    return {
      id: o.id,
      sent,
      with: sent ? o.recipient.username : o.sender.username,
      status: o.status === "PENDING" && !pending ? "EXPIRED" : o.status,
      createdAt: o.createdAt.toISOString(),
      expiresAt: o.expiresAt.toISOString(),
      // From my point of view: what I give and what I get.
      give: o.items.filter((i) => i.fromSender === sent).map((i) => photoView(i.photo, owns(i.photoId))),
      get: o.items.filter((i) => i.fromSender !== sent).map((i) => ({ ...photoView(i.photo, owns(i.photoId)), isNew: !owns(i.photoId) })),
      // Still possible right now (spares still there, photos still tradable). Only meaningful while pending.
      available: pending && o.items.every((i) => {
        const p = i.photo;
        return !p.isBonus && !p.hiddenAt && (TRADABLE_SERIES as readonly string[]).includes(p.series.status) && qty(giver(i.fromSender), i.photoId) >= 2;
      }),
    };
  };
  const pendingViews = open.map(view);
  return {
    optedIn: me.tradingOptInAt !== null,
    canTrade: me.ageVerifiedAt !== null || !(await isEnabled("ageVerification")),
    received: pendingViews.filter((o) => !o.sent),
    sent: pendingViews.filter((o) => o.sent),
    history: closed.map(view),
  };
}

/** Offers waiting for my answer (badge in the navigation). */
export async function pendingTradeCount(userId: string) {
  return prisma.tradeOffer.count({ where: { recipientId: userId, status: "PENDING", expiresAt: { gt: new Date() }, sender: { bannedAt: null, deletedAt: null } } });
}
