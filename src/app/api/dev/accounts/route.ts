import { getCurrentUser } from "@/server/auth";
import { prisma } from "@/server/db";
import { handle } from "@/server/http";
import { devLinksEnabled } from "@/server/mail";

/** Development only (MAIL_DEV_LINKS=1): the local test accounts, for the quick account switcher. */
export const GET = handle(async () => {
  if (!devLinksEnabled()) return new Response(null, { status: 404 });
  const [users, me] = await Promise.all([
    prisma.user.findMany({
      where: { email: { endsWith: "@onlycase.local" }, bannedAt: null, emailVerifiedAt: { not: null } },
      select: { id: true, username: true, email: true, role: true },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
    getCurrentUser(),
  ]);
  return Response.json({ current: me?.id ?? null, accounts: users });
});
