import { cookies } from "next/headers";
import { cookieLocale, isLocale, LOCALE_COOKIE } from "@/i18n/config";
import { prisma } from "@/server/db";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { enabledLocales } from "@/server/locales";
import { getProfile } from "@/server/profile";

export const GET = handle(async (req) => {
  const user = await requireUser();
  // The language shown is the language of our emails: keep the account in line with the visitor's explicit choice (the
  // cookie). Without one, the account's language becomes the cookie, so the next pages are in it.
  const chosen = cookieLocale(req.headers.get("cookie"));
  const enabled = await enabledLocales();
  if (isLocale(chosen) && enabled.includes(chosen)) {
    if (user.locale !== chosen) await prisma.user.update({ where: { id: user.id }, data: { locale: chosen } });
  } else if (chosen === null && isLocale(user.locale) && enabled.includes(user.locale)) {
    (await cookies()).set(LOCALE_COOKIE, user.locale, { path: "/", maxAge: 365 * 86_400, sameSite: "lax" });
  }
  return Response.json(await getProfile(user.id));
});
