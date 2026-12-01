import { localeOfRequest } from "@/i18n/server";
import { prisma } from "@/server/db";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { getProfile } from "@/server/profile";

export const GET = handle(async (req) => {
  const user = await requireUser();
  // The language shown is the language of our emails: keep the account in line with the visitor's cookie.
  const locale = localeOfRequest(req);
  if (user.locale !== locale) await prisma.user.update({ where: { id: user.id }, data: { locale } });
  return Response.json(await getProfile(user.id));
});
