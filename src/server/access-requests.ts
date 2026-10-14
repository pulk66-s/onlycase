import { Prisma, type AccessRequestStatus } from "@/generated/prisma/client";
import { asLocale, type Locale } from "@/i18n/config";
import { prisma } from "./db";
import { AppError } from "./errors";
import { signAccessAction, type RequestInfo } from "./access-email";
import { appUrl, mails, sendMail } from "./mail";
import { isSuperAdmin, superAdminEmail } from "./super-admin";

/** Closed beta: sign-up (password or Google) is limited to addresses whose access request was approved. */
export const inviteOnly = () => process.env.INVITE_ONLY === "1";

export const MAX_ACCESS_MESSAGE = 500;
const normalize = (e: string) => e.trim().toLowerCase();

/**
 * Records a request for beta access. Always succeeds silently (an existing account, a pending, approved or refused request
 * gives the same answer) so the form doesn't reveal which addresses are known.
 */
export async function requestAccess(input: { email: string; name: string; creator: boolean; message?: string | null; locale?: Locale }) {
  const email = normalize(input.email);
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) return;
  const data = { name: input.name.trim(), creator: input.creator, message: input.message?.trim() || null, locale: input.locale ?? "en" };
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
  void notifySuperAdmin(created);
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
  if (!inviteOnly() || isSuperAdmin(emailRaw)) return;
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
  });
  const registered = new Set(
    (await prisma.user.findMany({ where: { email: { in: rows.map((r) => r.email) } }, select: { email: true } })).map((u) => u.email),
  );
  return rows.map((r) => ({
    id: r.id, email: r.email, name: r.name, creator: r.creator, message: r.message, status: r.status,
    createdAt: r.createdAt.toISOString(), reviewedAt: r.reviewedAt?.toISOString() ?? null, registered: registered.has(r.email),
  }));
}

export const pendingAccessCount = () => prisma.accessRequest.count({ where: { status: "PENDING" } });

/**
 * Approves or refuses a request (a decision can be reversed). On approval the person is emailed a sign-up link;
 * `mailed: false` means the email couldn't be sent and the moderator should tell them another way.
 */
export async function decideAccessRequest(id: string, approve: boolean) {
  const req = await prisma.accessRequest.findUnique({ where: { id } });
  if (!req) throw new AppError("NOT_FOUND");
  const status = approve ? "APPROVED" : "REJECTED";
  if (req.status === status) return { mailed: false };
  await prisma.accessRequest.update({ where: { id }, data: { status, reviewedAt: new Date() } });
  if (!approve) return { mailed: false };
  try {
    await sendMail(mails.accessGranted(req.email, `${appUrl()}/?signup=1`, asLocale(req.locale)));
    return { mailed: true };
  } catch (e) {
    console.error("access granted email failed", e);
    return { mailed: false };
  }
}
