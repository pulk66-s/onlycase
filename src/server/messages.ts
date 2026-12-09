import { AppError } from "./errors";
import { prisma } from "./db";
import { blockStateFor, blockUser, isBlockedBetween, otherUserId, reportedMessageIds, reportMessage, unblockUser } from "./message-safety";
import { rateLimit } from "./ratelimit";

export const MAX_MESSAGE_LENGTH = 2000;
const PAGE = 100;

/** Conversations the user takes part in, either as the user who started them or as the creator. */
const mine = (userId: string) => ({ OR: [{ userId }, { creator: { userId } }] });
/** Conversations with an account taken down in an emergency (src/server/legal.ts) disappear for the other side. */
const noTakedown = { user: { takenDownAt: null }, creator: { user: { takenDownAt: null } } };

type Conv = { userId: string; creator: { userId: string } };
const sideOf = (c: Conv, me: string) => (c.userId === me ? "user" as const : c.creator.userId === me ? "creator" as const : null);

async function participant(me: string, conversationId: string) {
  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { creator: { select: { userId: true, handle: true, displayName: true, user: { select: { takenDownAt: true } } } }, user: { select: { username: true, takenDownAt: true } } },
  });
  const side = conv && sideOf(conv, me);
  if (!conv || !side) throw new AppError("NOT_FOUND"); // same answer whether it does not exist or is not yours
  if (conv.user.takenDownAt || conv.creator.user.takenDownAt) throw new AppError("NOT_FOUND");
  return { conv, side };
}

/** Finds or creates the conversation between the user and a creator (the creator must be active, never yourself). */
export async function openConversation(userId: string, handle: string) {
  const creator = await prisma.creator.findUnique({ where: { handle: handle.toLowerCase() } });
  if (!creator || !creator.active) throw new AppError("NOT_FOUND");
  if (creator.userId === userId) throw new AppError("INVALID_INPUT", "You cannot message yourself.");
  const conv = await prisma.conversation.upsert({
    where: { userId_creatorId: { userId, creatorId: creator.id } },
    create: { userId, creatorId: creator.id },
    update: {},
  });
  return { id: conv.id };
}

export async function sendMessage(userId: string, conversationId: string, rawBody: string) {
  const body = rawBody.trim();
  if (!body) throw new AppError("INVALID_INPUT", "Message is empty.");
  if (body.length > MAX_MESSAGE_LENGTH) throw new AppError("INVALID_INPUT", "Message is too long ({max} characters max).", { max: MAX_MESSAGE_LENGTH });
  const { conv, side } = await participant(userId, conversationId);
  // Same answer whoever blocked, so the blocked person is not told.
  if (await isBlockedBetween(userId, otherUserId(conv, userId))) throw new AppError("INVALID_INPUT", "Messaging is unavailable in this conversation.");
  // Writing to a creator who switched off creator mode is not possible; the creator can still answer old threads.
  if (side === "user") {
    const c = await prisma.creator.findUniqueOrThrow({ where: { id: conv.creatorId }, select: { active: true } });
    if (!c.active) throw new AppError("NOT_FOUND");
  }
  await rateLimit(`msg:${userId}`, 20, 60_000);
  const now = new Date();
  const [message] = await prisma.$transaction([
    prisma.message.create({ data: { conversationId, senderId: userId, body, createdAt: now } }),
    prisma.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: now, ...(side === "user" ? { userReadAt: now } : { creatorReadAt: now }) },
    }),
  ]);
  return toMessage(message, userId);
}

const toMessage = (m: { id: string; senderId: string; body: string; createdAt: Date }, me: string) =>
  ({ id: m.id, mine: m.senderId === me, body: m.body, createdAt: m.createdAt.toISOString() });

/** Inbox: most recently active first, with the other party, the last message and the unread count. */
export async function listConversations(userId: string) {
  const convs = await prisma.conversation.findMany({
    where: { ...mine(userId), ...noTakedown, messages: { some: {} } },
    orderBy: { lastMessageAt: "desc" },
    take: 100,
    include: {
      creator: { select: { userId: true, handle: true, displayName: true } },
      user: { select: { username: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  const unread = await unreadByConversation(userId);
  return convs.map((c) => {
    const side = sideOf(c, userId)!;
    const last = c.messages[0];
    return {
      id: c.id,
      with: side === "user" ? { name: c.creator.displayName, handle: c.creator.handle } : { name: c.user.username, handle: null },
      last: { body: last.body.slice(0, 140), mine: last.senderId === userId, createdAt: last.createdAt.toISOString() },
      unread: unread.get(c.id) ?? 0,
    };
  });
}

async function unreadByConversation(userId: string) {
  const rows = await prisma.$queryRaw<{ id: string; n: bigint }[]>`
    SELECT c."id", count(m."id") AS n
    FROM "Conversation" c
    JOIN "Creator" cr ON cr."id" = c."creatorId"
    JOIN "User" fan ON fan."id" = c."userId" AND fan."takenDownAt" IS NULL
    JOIN "User" cu ON cu."id" = cr."userId" AND cu."takenDownAt" IS NULL
    JOIN "Message" m ON m."conversationId" = c."id" AND m."senderId" <> ${userId}
      AND m."createdAt" > CASE WHEN c."userId" = ${userId} THEN c."userReadAt" ELSE c."creatorReadAt" END
    WHERE c."userId" = ${userId} OR cr."userId" = ${userId}
    GROUP BY c."id"`;
  return new Map(rows.map((r) => [r.id, Number(r.n)]));
}

export async function unreadCount(userId: string) {
  let total = 0;
  for (const n of (await unreadByConversation(userId)).values()) total += n;
  return total;
}

/** Latest messages of a conversation (oldest first); opening it marks the other side's messages as read. */
export async function getConversation(userId: string, conversationId: string) {
  const { conv, side } = await participant(userId, conversationId);
  const latest = await prisma.message.findMany({ where: { conversationId }, orderBy: { createdAt: "desc" }, take: PAGE });
  await prisma.conversation.update({
    where: { id: conversationId },
    data: side === "user" ? { userReadAt: new Date() } : { creatorReadAt: new Date() },
  });
  const other = otherUserId(conv, userId);
  const [blocked, reported] = await Promise.all([blockStateFor(userId, other), reportedMessageIds(userId, conversationId)]);
  return {
    id: conv.id,
    with: side === "user" ? { name: conv.creator.displayName, handle: conv.creator.handle } : { name: conv.user.username, handle: null },
    blocked,
    messages: latest.reverse().map((m) => ({ ...toMessage(m, userId), reported: reported.has(m.id) })),
  };
}

/** Reports a message of the other side (or the whole conversation when `messageId` is omitted). */
export async function reportInConversation(userId: string, conversationId: string, input: Parameters<typeof reportMessage>[2]) {
  const { conv } = await participant(userId, conversationId);
  return reportMessage(userId, conv, input);
}

/** Blocks or unblocks the other person of a conversation. */
export async function setBlocked(userId: string, conversationId: string, blocked: boolean) {
  const { conv } = await participant(userId, conversationId);
  const other = otherUserId(conv, userId);
  if (blocked) await blockUser(userId, other); else await unblockUser(userId, other);
  return { blocked: await blockStateFor(userId, other) };
}
