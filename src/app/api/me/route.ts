import { cookieLocale, isOfferedLocale } from "@/i18n/config";
import { prisma } from "@/server/db";
import { requireUser, settleMemberLocale } from "@/server/auth";
import { handle } from "@/server/http";
import { enabledLocales } from "@/server/locales";
import { getProfile } from "@/server/profile";

export const GET = handle(async (req) => {
  // The app's bootstrap call: the only one that clears a stale session cookie (see getCurrentUser).
  const user = await requireUser({ clearStaleCookie: true });
  // The language shown is the language of our emails: keep the account in line with the visitor's explicit choice (the
  // cookie). Without a usable cookie, the member's language (browser, else account) goes into both.
  const chosen = cookieLocale(req.headers.get("cookie"));
  if (isOfferedLocale(chosen, await enabledLocales())) {
    if (user.locale !== chosen) await prisma.user.update({ where: { id: user.id }, data: { locale: chosen } });
  } else {
    await settleMemberLocale(user.id, req, user.locale);
  }
  return Response.json(await getProfile(user.id));
});
