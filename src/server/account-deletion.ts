import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { featureRequestFilesOf } from "./feature-requests";
import { hold, isHeldSql } from "./hold-sql";
import { payloadOf, retainedIdentityRow } from "./identity-retention";
import { eraseAgeCheckSessions } from "./age-verification";
import { eraseKycSessions } from "./kyc";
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
 * subscriptions ended, creator profile off sale), but data under an active hold is not erased (GDPR art. 17(3)(b) and (e)),
 * with the very predicate of the retention purge (src/server/hold-sql.ts):
 *  - the account itself (or its address) held: nothing is erased;
 *  - a message or a conversation held, whoever the hold names (the other party included): kept, and so is the sender's
 *    identity (who wrote it is part of the evidence);
 *  - its connection logs, photos or collections held: its identity (address, username, creator handle and name, identity
 *    checks at the provider) is kept; the rest is erased.
 * The erasure completes once no hold remains (`completeDeferredErasures`, run when a hold is lifted and every day). The member
 * is told the erasure is deferred, unless a hold comes from a confidential requisition or takedown: then they get the plain
 * account-closure message (the reason is journaled).
 *
 * With the flag `retainDeletedIdentity` on, the sign-up identity is kept encrypted (src/server/identity-retention.ts), written
 * at closure (step 1) from the row read before anything is cleared, whether or not a hold defers the erasure.
 */
export async function deleteAccount(userId: string, password: string | undefined): Promise<{ erasureDeferred: boolean }> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { creator: { select: { handle: true, displayName: true } } } });
  if (user.deletedAt) throw new AppError("NOT_FOUND");
  if (user.bannedAt) throw new AppError("FORBIDDEN", "This account is suspended; contact support to delete it.");
  if (user.passwordHash && !(await verifyPassword(password ?? "", user.passwordHash))) {
    throw new AppError("INVALID_CREDENTIALS", "Wrong password.");
  }
  await closeAccount(userId, payloadOf(user, user.creator));
  const r = await eraseAccountData(userId);
  // A confidential hold: the member must not learn about it.
  return { erasureDeferred: r.erasureDeferred && !r.confidential };
}

/** Step 1, never deferred: the account can no longer be used, and nothing new happens in its name. */
async function closeAccount(userId: string, identity: Parameters<typeof retainedIdentityRow>[1]) {
  const now = new Date();
  // Flag retainDeletedIdentity: what the member gave at sign-up, encrypted, before the Google link is cleared below. Never
  // blocks the closure (no usable key: nothing kept, the error is logged).
  const retained = await retainedIdentityRow(userId, identity, now);
  await prisma.$transaction(async (tx) => {
    const creator = await tx.creator.findUnique({ where: { userId }, select: { id: true } });
    await closeOpenTrades(tx, userId);
    await tx.session.deleteMany({ where: { userId } });
    await tx.apiToken.deleteMany({ where: { userId } });
    await tx.emailToken.deleteMany({ where: { userId } });
    // Two-factor authentication goes with the other credentials: nothing is left to sign in with.
    await tx.twoFactorChallenge.deleteMany({ where: { userId } });
    await tx.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    await tx.twoFactor.deleteMany({ where: { userId } });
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
    if (retained) await tx.retainedIdentity.create({ data: retained });
  });
}

/* ---------- What a hold keeps of an account ($1 = the user id) ---------- */

/** The account's own content and connection logs (besides the account itself). */
const OWN_DATA = `((h."entityType" = 'CONNECTION_LOGS' AND h."entityId" = $1)
  OR EXISTS (SELECT 1 FROM "Series" xs JOIN "Creator" xc ON xc."id" = xs."creatorId" WHERE xc."userId" = $1 AND ${hold.series('xs."id"')})
  OR EXISTS (SELECT 1 FROM "Photo" xp JOIN "Series" xs2 ON xs2."id" = xp."seriesId" JOIN "Creator" xc2 ON xc2."id" = xs2."creatorId" WHERE xc2."userId" = $1 AND ${hold.photo('xp."id"')}))`;
/** Its conversations (as a member or as a creator). */
const OWN_CONVERSATIONS = `EXISTS (SELECT 1 FROM "Conversation" xv JOIN "Creator" xvc ON xvc."id" = xv."creatorId" WHERE (xv."userId" = $1 OR xvc."userId" = $1) AND ${hold.conversation('xv."id"')})`;
/** The hold comes from a confidential requisition or takedown. */
const CONFIDENTIAL = `(EXISTS (SELECT 1 FROM "Requisition" xr WHERE xr."id" = h."requisitionId" AND xr."confidential") OR EXISTS (SELECT 1 FROM "Takedown" xt WHERE xt."id" = h."takedownId" AND xt."confidential"))`;
const ACCOUNT_HELD = isHeldSql(hold.account("$1"));
const IDENTITY_HELD = isHeldSql(OWN_DATA);
const ANY_CONFIDENTIAL = isHeldSql(`(${hold.account("$1")} OR ${OWN_DATA} OR ${OWN_CONVERSATIONS}) AND ${CONFIDENTIAL}`);

type ProviderSession = { provider: string; externalId: string };

async function flag(tx: Tx, sql: string, userId: string) {
  const [row] = await tx.$queryRawUnsafe<{ v: boolean }[]>(`SELECT ${sql} AS v`, userId);
  return row.v;
}

/**
 * Step 2: erases the personal data of a closed account, except what an active legal hold covers. Idempotent: run again once
 * holds are lifted, it erases what was kept. `erasureDeferred` is true while something still waits for a hold; `confidential`
 * when one of those holds comes from a confidential requisition or takedown.
 */
export async function eraseAccountData(userId: string): Promise<{ erasureDeferred: boolean; confidential: boolean }> {
  const requestFiles = await featureRequestFilesOf(userId);
  const out = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, include: { creator: { select: { id: true } } } });
    if (!user.deletedAt) throw new AppError("NOT_FOUND");
    const wasDeferred = user.erasureDeferredAt !== null;
    const now = new Date();
    const confidential = await flag(tx, ANY_CONFIDENTIAL, userId);
    const why = (base: string) => (confidential ? `${base} (confidential hold: the member was shown the plain closure message)` : base);

    if (await flag(tx, ACCOUNT_HELD, userId)) {
      if (!wasDeferred) {
        await tx.user.update({ where: { id: userId }, data: { erasureDeferredAt: now } });
        await tx.moderationLog.create({ data: { action: "DEFER_ERASURE", targetType: "user", targetId: userId, targetLabel: user.username, note: why("Account under a legal hold: erasure deferred").slice(0, 300) } });
      }
      return { erasureDeferred: true, confidential, filesGone: false, kyc: [] as ProviderSession[], age: [] as ProviderSession[] };
    }

    const creatorId = user.creator?.id;
    // Messages: blank the ones kept as report evidence, delete the rest, then the conversations that no report points to.
    // Anything a hold covers stays as it is (evidence), whoever the hold names: the other party's hold keeps the conversation.
    const messageFree = `NOT ${isHeldSql(hold.message('m."id"'))}`;
    await tx.$executeRawUnsafe(`UPDATE "Message" m SET "body" = '[deleted]' WHERE m."senderId" = $1 AND EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."messageId" = m."id") AND ${messageFree}`, userId);
    await tx.$executeRawUnsafe(`DELETE FROM "Message" m WHERE m."senderId" = $1 AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."messageId" = m."id") AND ${messageFree}`, userId);
    await tx.$executeRawUnsafe(
      `DELETE FROM "Conversation" c WHERE (c."userId" = $1 OR c."creatorId" = $2)
         AND NOT EXISTS (SELECT 1 FROM "MessageReport" r WHERE r."conversationId" = c."id")
         AND NOT EXISTS (SELECT 1 FROM "Message" m JOIN "MessageReport" r ON r."messageId" = m."id" WHERE m."conversationId" = c."id")
         AND NOT ${isHeldSql(hold.conversation('c."id"'))}`,
      userId, creatorId ?? "",
    );
    const [{ n: kept }] = await tx.$queryRawUnsafe<{ n: number }[]>(
      `SELECT ((SELECT count(*) FROM "Message" m WHERE m."senderId" = $1 AND m."body" <> '[deleted]' AND ${isHeldSql(hold.message('m."id"'))})
             + (SELECT count(*) FROM "Conversation" c WHERE (c."userId" = $1 OR c."creatorId" = $2) AND ${isHeldSql(hold.conversation('c."id"'))}))::int AS n`,
      userId, creatorId ?? "",
    );
    // Who wrote a held message, and whose content or connection logs are held: the identity stays too.
    const keepIdentity = kept > 0 || (await flag(tx, IDENTITY_HELD, userId));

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
    await tx.discordLink.deleteMany({ where: { userId } }); // the link to a Discord account (flag discord): the bot then removes the roles
    await tx.userBlock.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } });
    await tx.rateLimitHit.deleteMany({ where: { key: `login-alert:${userId}` } }); // the new sign-in alert's hourly counter
    await tx.emailLog.deleteMany({ where: { to: user.email.toLowerCase() } });

    let kyc: ProviderSession[] = [], age: ProviderSession[] = [];
    if (!keepIdentity) {
      // Age checks at the provider: part of the identity, like the creator's KYC below.
      age = await tx.ageCheckSession.findMany({ where: { userId }, select: { provider: true, externalId: true } });
      await tx.ageCheckSession.deleteMany({ where: { userId } });
    }
    if (creatorId && !keepIdentity) {
      kyc = await tx.kycSession.findMany({ where: { creatorId }, select: { provider: true, externalId: true } });
      await tx.creator.update({ where: { id: creatorId }, data: { active: false, displayName: "Deleted creator", handle: `deleted-${creatorId}`, bio: null } });
      await tx.kycSession.deleteMany({ where: { creatorId } });
    }
    await tx.user.update({
      where: { id: userId },
      data: {
        ...(keepIdentity ? {} : { email: `deleted-${userId}@deleted.invalid`, username: `deleted-${userId}` }),
        passwordHash: null,
        googleId: null,
        emailVerifiedAt: null,
        ageVerifiedAt: null,
        firstCountry: null,
        lastCountry: null,
        weeklySpendLimitCents: null,
        tradingOptInAt: null,
        referralCode: null,
        erasureDeferredAt: keepIdentity ? (user.erasureDeferredAt ?? now) : null,
      },
    });
    if (keepIdentity && !wasDeferred) {
      await tx.moderationLog.create({ data: { action: "DEFER_ERASURE", targetType: "user", targetId: userId, targetLabel: user.username, note: why(`Held data (${kept} messages or conversations, or own content and connection logs): identity kept`).slice(0, 300) } });
    }
    if (!keepIdentity && wasDeferred) {
      await tx.moderationLog.create({ data: { action: "COMPLETE_ERASURE", targetType: "user", targetId: userId, targetLabel: `deleted-${userId}`, note: "Deferred erasure completed" } });
    }
    return { erasureDeferred: keepIdentity, confidential, filesGone: true, kyc, age };
  });
  // The feature requests (and their attachment rows) are gone unless the whole account is held.
  if (out.filesGone) await Promise.all(requestFiles.map(deleteAttachment));
  await eraseKycSessions(out.kyc);
  await eraseAgeCheckSessions(out.age);
  return { erasureDeferred: out.erasureDeferred, confidential: out.confidential };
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
