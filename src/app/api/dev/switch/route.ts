import { z } from "zod";
import { endSession, startSession } from "@/server/auth";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { devLinksEnabled } from "@/server/mail";
import { readJson } from "@/server/request-body";

const Body = z.object({ userId: z.string().min(1) });

/** Development only (MAIL_DEV_LINKS=1): signs in as one of the local test accounts without a password. */
export const POST = handle(async (req) => {
  if (!devLinksEnabled()) return new Response(null, { status: 404 });
  const { userId } = Body.parse(await readJson(req));
  const user = await prisma.user.findFirst({ where: { id: userId, email: { endsWith: "@onlycase.local" }, bannedAt: null, emailVerifiedAt: { not: null } } });
  if (!user) throw new AppError("NOT_FOUND");
  await endSession();
  await startSession(user.id, req);
  return Response.json({ ok: true });
});
