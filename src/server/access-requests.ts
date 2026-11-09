import { Prisma, type AccessRequestStatus } from "@/generated/prisma/client";
import { asLocale, type Locale } from "@/i18n/config";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { fullName, signAccessAction, type RequestInfo } from "./access-email";
import { isEnabled } from "./flags";
import { appUrl, mails, sendMail } from "./mail";
import { log } from "./moderation";
import { referrerByCode } from "./referrals";
import { newToken, sha256 } from "./session";
import { isSuperAdmin, superAdminEmail } from "./super-admin";

/**
 * Closed beta (INVITE_ONLY=1, or the `beta` flag switched on from the admin panel): sign-up (password or Google) is limited to
 * addresses whose access request was approved. An approved person gets a one-time invitation link that creates the account
 * already verified and signed in; they can also sign up the usual way with the approved address.
 */
export async function inviteOnly() {
  return process.env.INVITE_ONLY === "1" || (await isEnabled("beta"));
}

/** Welcome email for an account created during the closed beta. Not awaited by callers: a mail failure must not fail the sign-up. */
export async function sendBetaWelcome(email: string) {
  try {
    if (await inviteOnly()) await sendMail(mails.betaWelcome(email));
  } catch (e) {
    console.error("beta welcome email failed", e);
  }
}

/** Validity of an invitation link. */
export const INVITE_DAYS = 14;

export const MAX_ACCESS_MESSAGE = 500;
const normalize = (e: string) => e.trim().toLowerCase();

/**
 * Records a request for beta access. Always succeeds silently (an existing account, a pending, approved or refused request
 * gives the same answer) so the form doesn't reveal which addresses are known.
 */
export async function requestAccess(input: {
  email: string; firstName: string; lastName: string; username: string; creator: boolean; message?: string | null; locale?: Locale;
  /** Code of the referral link the person came through: kept with the request, then given to the account created from it. */
  referralCode?: string | null;
}) {
  const email = normalize(input.email);
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) return;
  const referrer = await referrerByCode(input.referralCode);
  const referrerId = referrer?.id ?? null;
  const data = { firstName: input.firstName.trim(), lastName: input.lastName.trim(), username: input.username.trim(), creator: input.creator, message: input.message?.trim() || null, locale: input.locale ?? "en", ...(referrerId && { referrerId }) };
  const existing = await prisma.accessRequest.findUnique({ where: { email }, select: { status: true } });
  // A pending request is refreshed; a decided one stays as it is.
  if (existing) {
    if (existing.status === "PENDING") await prisma.accessRequest.update({ where: { email }, data });
    return;
  }
  let created;
  try {
    created = await prisma.accessRequest.create({ data: { email, ...data } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return; // same address sent twice at once
    throw e;
  }
  // Not awaited: the answer must not take longer (or fail) depending on the mail server.
  void notifySuperAdmin({ ...created, referrer: referrer?.username ?? null });
}

/** Emails the super admin about a new request (when SUPER_ADMIN_EMAIL is set). */
export async function notifySuperAdmin(req: RequestInfo & { id: string }) {
  const to = superAdminEmail();
  if (!to) return;
  try {
    const admin = await prisma.user.findUnique({ where: { email: to }, select: { locale: true } });
    const link = (action: "approve" | "reject") => {
      const token = signAccessAction(req.id, action);
      return token ? `${appUrl()}/api/access-requests/decide?t=${token}` : null;
    };
    await sendMail(mails.accessRequested(to, req, { panel: appUrl(), approve: link("approve"), reject: link("reject") }, asLocale(admin?.locale ?? "fr")));
  } catch (e) {
    console.error("access request notification failed", e);
  }
}

/** Throws unless the address may create an account (always allowed outside the closed beta). */
export async function assertMayRegister(emailRaw: string) {
  if (isSuperAdmin(emailRaw) || !(await inviteOnly())) return;
  const req = await prisma.accessRequest.findUnique({ where: { email: normalize(emailRaw) }, select: { status: true } });
  if (req?.status !== "APPROVED") {
    throw new AppError("ACCESS_NOT_GRANTED", "OnlyCase is in closed beta and this address hasn't been granted access yet. Request access first.");
  }
}

export async function listAccessRequests(status: AccessRequestStatus) {
  const rows = await prisma.accessRequest.findMany({
    where: { status },
    orderBy: { createdAt: status === "PENDING" ? "asc" : "desc" },
    take: 200,
    include: { decidedBy: { select: { username: true } }, referrer: { select: { username: true } } },
  });
  const now = new Date();
  const registered = new Set(
    (await prisma.user.findMany({ where: { email: { in: rows.map((r) => r.email) } }, select: { email: true } })).map((u) => u.email),
  );
  return rows.map((r) => ({
    id: r.id, email: r.email, firstName: r.firstName, lastName: r.lastName, username: r.username, creator: r.creator, message: r.message, status: r.status,
    createdAt: r.createdAt.toISOString(), reviewedAt: r.reviewedAt?.toISOString() ?? null, registered: registered.has(r.email),
    decidedBy: r.decidedBy?.username ?? null, referredBy: r.referrer?.username ?? null,
    // Approved, not signed up yet, and the invitation link is no longer valid: the moderator can send a fresh one.
    inviteExpired: r.status === "APPROVED" && !r.usedAt && !registered.has(r.email) && (!r.inviteExpiresAt || r.inviteExpiresAt <= now),
  }));
}

export const pendingAccessCount = () => prisma.accessRequest.count({ where: { status: "PENDING" } });

/**
 * Approves or refuses a request (a decision can be reversed; approving again sends a fresh invitation). On approval the person is
 * emailed a one-time link to create their account; on refusal, a polite email. `mailed: false` means the email couldn't be sent
 * and the moderator should tell them another way. `adminId` is null when decided from the super admin's email links.
 */
export async function decideAccessRequest(id: string, approve: boolean, adminId: string | null = null) {
  const req = await prisma.accessRequest.findUnique({ where: { id } });
  if (!req) throw new AppError("NOT_FOUND");
  const status = approve ? "APPROVED" : "REJECTED";
  if (!approve && req.status === status) return { mailed: false };
  if (req.usedAt) throw new AppError("INVALID_INPUT", "This person has already created their account.");
  const token = approve ? newToken() : null;
  await prisma.$transaction(async (tx) => {
    await tx.accessRequest.update({
      where: { id },
      data: {
        status, reviewedAt: new Date(), decidedById: adminId,
        inviteTokenHash: token ? sha256(token) : null, inviteExpiresAt: token ? new Date(Date.now() + INVITE_DAYS * 86_400_000) : null,
      },
    });
    await log(tx, adminId, approve ? "APPROVE_ACCESS" : "REJECT_ACCESS", "access", id, `${fullName(req)} <${req.email}>`);
  });
  try {
    await sendMail(token
      ? mails.accessApproved(req.email, req.firstName, `${appUrl()}/?invite=${token}`, asLocale(req.locale))
      : mails.accessRejected(req.email, req.firstName, asLocale(req.locale)));
    return { mailed: true };
  } catch (e) {
    console.error("access decision email failed", e);
    return { mailed: false };
  }
}

/* ---------- Invitations ---------- */

const validInvite = (token: string) => ({ inviteTokenHash: sha256(token), status: "APPROVED" as const, usedAt: null, inviteExpiresAt: { gt: new Date() } });

/** What the sign-up form shows for an invitation link: who it is for. Null when the link is invalid, used or expired. */
export async function invitation(token: string) {
  return prisma.accessRequest.findFirst({ where: validInvite(token), select: { email: true, firstName: true, username: true } });
}

/** Uses up an invitation for the account being created (in the same transaction). Returns the invited address. */
export async function claimInvitation(tx: Tx, token: string) {
  const r = await tx.accessRequest.findFirst({ where: validInvite(token) });
  if (!r) throw new AppError("INVALID_TOKEN", "This invitation is invalid, already used or expired.");
  const claimed = await tx.accessRequest.updateMany({ where: { id: r.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count !== 1) throw new AppError("INVALID_TOKEN", "This invitation is invalid, already used or expired.");
  return { id: r.id, email: r.email };
}

/** An approved address signed up without the link (password or Google): its request is used up by that account. */
export async function markAccessUsed(email: string, userId: string) {
  await prisma.accessRequest.updateMany({ where: { email: normalize(email), status: "APPROVED", usedAt: null }, data: { usedAt: new Date(), userId } });
}
