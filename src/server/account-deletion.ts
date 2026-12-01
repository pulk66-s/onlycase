import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { featureRequestFilesOf } from "./feature-requests";
import { eraseKycSessions } from "./kyc";
import { isUserHeld } from "./legal-hold";
import { verifyPassword } from "./password";
import { deleteAttachment } from "./storage";
import { closeOpenTrades } from "./trades";

/**
 * Erases an account (GDPR art. 17). The `User` row is kept but pseudonymised, because the draw log (`Opening`, append-only),
 * purchases (accounting retention) and moderation evidence must stay consistent; nothing that identifies the person remains.
 * Messages are deleted unless a moderation report relies on them (the report keeps its own snapshot, the message body is blanked).
 * A creator's draws are taken off sale; buyers keep what they own.
 *
 * Legal hold (src/server/legal.ts): the account is always closed at once (no sign-in, sessions and tokens revoked, trades and
 * subscriptions ended, creator profile off sale), but data under an active hold is not erased (GDPR art. 17(3)(b) and (e): a
 * legal obligation, or the establishment of legal claims): the whole account when the account itself (or its address) is held,
 * otherwise only the held messages and conversations. The member is told the erasure is deferred; it completes by itself once
 * no hold remains (`completeDeferredErasures`, run when a hold is lifted and every day).
 */
export async function deleteAccount(userId: string, password: string | undefined): Promise<{ erasureDeferred: boolean }> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.deletedAt) throw new AppError("NOT_FOUND");
  if (user.bannedAt) throw new AppError("FORBIDDEN", "This account is suspended; contact support to delete it.");
  if (user.passwordHash && !(await verifyPassword(password ?? "", user.passwordHash))) {
    throw new AppError("INVALID_CREDENTIALS", "Wrong password.");
  }
  await closeAccount(userId);
  return eraseAccountData(userId);
}

/** Step 1, never deferred: the account can no longer be used, and nothing new happens in its name. */
async function closeAccount(userId: string) {
  await prisma.$transaction(async (tx) => {
    const now = new Date();
    const creator = await tx.creator.findUnique({ where: { userId }, select: { id: true } });
    await closeOpenTrades(tx, userId);
    await tx.session.deleteMany({ where: { userId } });
    await tx.apiToken.deleteMany({ where: { userId } });
    await tx.emailToken.deleteMany({ where: { userId } });
    // No more renewals; the billing history stays for accounting.
    await tx.subscription.updateMany({ where: { userId, status: { not: "ENDED" } }, data: { status: "ENDED", endedAt: now, endReason: "ACCOUNT_CLOSED" } });
    if (creator) {
      await tx.series.updateMany({ where: { creatorId: creator.id, status: { in: ["LIVE", "DRAFT"] } }, data: { status: "ARCHIVED" } });
      await tx.case.updateMany({ where: { series: { creatorId: creator.id } }, data: { active: false } });
      await tx.subscriptionPlan.updateMany({ where: { creatorId: creator.id }, data: { active: false } });
      await tx.creator.update({ where: { id: creator.id }, data: { active: false } });
    }
    // No credential is left: no password, no Google link, no verified address (no reset link either).
    await tx.user.update({ where: { id: userId }, data: { passwordHash: null, googleId: null, emailVerifiedAt: null, deletedAt: now } });
  });
}

/** Ids of the held messages and conversations (a held conversation keeps all its messages). */
async function heldMessaging(tx: Tx) {
  const holds = await tx.legalHold.findMany({ where: { endedAt: null, entityType: { in: ["MESSAGE", "CONVERSATION"] } }, select: { entityType: true, entityId: true } });
  return {
    messages: holds.filter((h) => h.entityType === "MESSAGE").map((h) => h.entityId),
    conversations: holds.filter((h) => h.entityType === "CONVERSATION").map((h) => h.entityId),
  };
}

/**
 * Step 2: erases the personal data of a closed account, except what an active legal hold covers. Idempotent: run again once
 * holds are lifted, it erases what was kept. `erasureDeferred` is true while something still waits for a hold.
 */
export async function eraseAccountData(userId: string): Promise<{ erasureDeferred: boolean }> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { creator: { select: { id: true } } } });
  if (!user.deletedAt) throw new AppError("NOT_FOUND");
  const wasDeferred = user.erasureDeferredAt !== null;

  if (await isUserHeld(prisma, userId)) {
    if (!wasDeferred) {
      await prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: userId }, data: { erasureDeferredAt: new Date() } });
        await tx.moderationLog.create({ data: { action: "DEFER_ERASURE", targetType: "user", targetId: userId, targetLabel: user.username, note: "Account under a legal hold: erasure deferred" } });
      });
    }
    return { erasureDeferred: true };
  }

  const requestFiles = await featureRequestFilesOf(userId);
  const kycSessions = user.creator ? await prisma.kycSession.findMany({ where: { creatorId: user.creator.id }, select: { provider: true, externalId: true } }) : [];
  const erasureDeferred = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const creatorId = user.creator?.id;
    const mine = { OR: [{ userId }, ...(creatorId ? [{ creatorId }] : [])] };
    const held = await heldMessaging(tx);
    const notHeld = { id: { notIn: held.messages }, conversationId: { notIn: held.conversations } };

    // Messages: blank the ones kept as report evidence, delete the rest, then the conversations that no report points to.
    // Held messages and conversations stay as they are (evidence) until their hold ends.
    const reported = { reports: { some: {} } };
    await tx.message.updateMany({ where: { senderId: userId, ...reported, ...notHeld }, data: { body: "[deleted]" } });
    await tx.message.deleteMany({ where: { senderId: userId, reports: { none: {} }, ...notHeld } });
    await tx.conversation.deleteMany({
      where: { ...mine, id: { notIn: held.conversations }, reports: { none: {} }, messages: { none: { OR: [{ reports: { some: {} } }, { id: { in: held.messages } }] } } },
    });
    const kept = await tx.message.count({ where: { senderId: userId, body: { not: "[deleted]" }, OR: [{ id: { in: held.messages } }, { conversationId: { in: held.conversations } }] } })
      + await tx.conversation.count({ where: { ...mine, id: { in: held.conversations } } });

    // Beta: the access request (name, address) and the feedback sent are personal data too.
    await tx.accessRequest.deleteMany({ where: { OR: [{ userId }, { email: user.email }] } });
    await tx.feedback.deleteMany({ where: { userId } });
    await tx.featureRequest.deleteMany({ where: { userId } }); // attachments go with them (cascade), files right after
    // Comments keep their place in other members' threads, emptied like a removed comment; votes and follows go.
    await tx.featureComment.updateMany({ where: { userId, deletedAt: null }, data: { body: "", deletedAt: now } });
    await tx.featureVote.deleteMany({ where: { userId } });
    await tx.featureFollow.deleteMany({ where: { userId } });
    await tx.favourite.deleteMany({ where: { userId } });
    // DSA notices they filed (signed in, or with their address) stay for their retention period (proof of the moderation),
    // without who sent them.
    await tx.notice.updateMany({ where: { OR: [{ notifierId: userId }, { notifierEmail: user.email.toLowerCase() }] }, data: { notifierName: null, notifierEmail: null } });
    await tx.betaPoint.deleteMany({ where: { userId } });
    await tx.userBlock.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } });
    await tx.emailLog.deleteMany({ where: { to: user.email.toLowerCase() } });

    if (creatorId) {
      await tx.creator.update({ where: { id: creatorId }, data: { active: false, displayName: "Deleted creator", handle: `deleted-${creatorId}`, bio: null } });
      await tx.kycSession.deleteMany({ where: { creatorId } });
    }

    await tx.user.update({
      where: { id: userId },
      data: {
        email: `deleted-${userId}@deleted.invalid`,
        username: `deleted-${userId}`,
        passwordHash: null,
        googleId: null,
        emailVerifiedAt: null,
        ageVerifiedAt: null,
        weeklySpendLimitCents: null,
        tradingOptInAt: null,
        referralCode: null,
        erasureDeferredAt: kept > 0 ? (user.erasureDeferredAt ?? now) : null,
      },
    });
    if (kept > 0 && !wasDeferred) {
      await tx.moderationLog.create({ data: { action: "DEFER_ERASURE", targetType: "user", targetId: userId, targetLabel: user.username, note: `${kept} held messages kept until their hold ends` } });
    }
    if (kept === 0 && wasDeferred) {
      await tx.moderationLog.create({ data: { action: "COMPLETE_ERASURE", targetType: "user", targetId: userId, targetLabel: `deleted-${userId}`, note: "Deferred erasure completed" } });
    }
    return kept > 0;
  });
  await Promise.all(requestFiles.map(deleteAttachment));
  await eraseKycSessions(kycSessions);
  return { erasureDeferred };
}

/** Completes the erasures that waited for a legal hold, where none remains. Returns how many accounts it went through. */
export async function completeDeferredErasures() {
  const waiting = await prisma.user.findMany({ where: { deletedAt: { not: null }, erasureDeferredAt: { not: null } }, select: { id: true } });
  let done = 0;
  for (const u of waiting) {
    try {
      if (!(await eraseAccountData(u.id)).erasureDeferred) done++;
    } catch (e) {
      console.error("deferred erasure failed", u.id, e);
    }
  }
  return done;
}
