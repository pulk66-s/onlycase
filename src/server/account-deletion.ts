import { prisma } from "./db";
import { AppError } from "./errors";
import { featureRequestFilesOf } from "./feature-requests";
import { payloadOf, retainedIdentityRow } from "./identity-retention";
import { eraseKycSessions } from "./kyc";
import { verifyPassword } from "./password";
import { deleteAttachment } from "./storage";
import { closeOpenTrades } from "./trades";

/**
 * Erases an account (GDPR art. 17). The `User` row is kept but pseudonymised, because the draw log (`Opening`, append-only),
 * purchases (accounting retention) and moderation evidence must stay consistent; nothing that identifies the person remains.
 * Messages are deleted unless a moderation report relies on them (the report keeps its own snapshot, the message body is blanked).
 * A creator's draws are taken off sale; buyers keep what they own.
 * With the flag `retainDeletedIdentity` on, the sign-up identity is first kept encrypted (src/server/identity-retention.ts).
 */
export async function deleteAccount(userId: string, password: string | undefined) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { creator: { select: { id: true, handle: true, displayName: true } } } });
  if (user.deletedAt) throw new AppError("NOT_FOUND");
  if (user.bannedAt) throw new AppError("FORBIDDEN", "This account is suspended; contact support to delete it.");
  if (user.passwordHash && !(await verifyPassword(password ?? "", user.passwordHash))) {
    throw new AppError("INVALID_CREDENTIALS", "Wrong password.");
  }

  const requestFiles = await featureRequestFilesOf(userId);
  const kycSessions = user.creator ? await prisma.kycSession.findMany({ where: { creatorId: user.creator.id }, select: { provider: true, externalId: true } }) : [];
  await prisma.$transaction(async (tx) => {
    const now = new Date();
    const creatorId = user.creator?.id;
    const mine = { OR: [{ userId }, ...(creatorId ? [{ creatorId }] : [])] };

    // Messages: blank the ones kept as report evidence, delete the rest, then the conversations that no report points to.
    const reported = { reports: { some: {} } };
    await tx.message.updateMany({ where: { senderId: userId, ...reported }, data: { body: "[deleted]" } });
    await tx.message.deleteMany({ where: { senderId: userId, reports: { none: {} } } });
    await tx.conversation.deleteMany({ where: { ...mine, reports: { none: {} }, messages: { none: { reports: { some: {} } } } } });

    await closeOpenTrades(tx, userId);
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
    await tx.combatGame.deleteMany({ where: { userId } });
    await tx.combatProgress.deleteMany({ where: { userId } });
    await tx.betaPoint.deleteMany({ where: { userId } });
    await tx.userBlock.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } });
    await tx.session.deleteMany({ where: { userId } });
    await tx.apiToken.deleteMany({ where: { userId } });
    await tx.twoFactorChallenge.deleteMany({ where: { userId } });
    await tx.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    await tx.twoFactor.deleteMany({ where: { userId } });
    await tx.emailToken.deleteMany({ where: { userId } });
    await tx.rateLimitHit.deleteMany({ where: { key: `login-alert:${userId}` } }); // the new sign-in alert's hourly counter
    await tx.emailLog.deleteMany({ where: { to: user.email.toLowerCase() } });
    // No more renewals; the billing history stays for accounting.
    await tx.subscription.updateMany({ where: { userId, status: { not: "ENDED" } }, data: { status: "ENDED", endedAt: now, endReason: "ACCOUNT_CLOSED" } });

    if (creatorId) {
      await tx.series.updateMany({ where: { creatorId, status: { in: ["LIVE", "DRAFT"] } }, data: { status: "ARCHIVED" } });
      await tx.case.updateMany({ where: { series: { creatorId } }, data: { active: false } });
      await tx.subscriptionPlan.updateMany({ where: { creatorId }, data: { active: false } });
      await tx.creator.update({ where: { id: creatorId }, data: { active: false, displayName: "Deleted creator", handle: `deleted-${creatorId}`, bio: null } });
      await tx.kycSession.deleteMany({ where: { creatorId } });
    }

    // Flag retainDeletedIdentity: what the member gave at sign-up, encrypted, from the row read above. Never blocks the erasure.
    const retained = await retainedIdentityRow(userId, payloadOf(user, user.creator), now);
    if (retained) await tx.retainedIdentity.create({ data: retained });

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
        deletedAt: now,
      },
    });
  });
  await Promise.all(requestFiles.map(deleteAttachment));
  await eraseKycSessions(kycSessions);
}
