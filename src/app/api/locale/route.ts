import { z } from "zod";
import { cookies } from "next/headers";
import { getCurrentUser } from "@/server/auth";
import { handle } from "@/server/http";
import { prisma } from "@/server/db";
import { LOCALE_COOKIE, LOCALES } from "@/i18n/config";
import { AppError } from "@/server/errors";
import { enabledLocales } from "@/server/locales";
import { readJson } from "@/server/request-body";

const body = z.object({ locale: z.enum(LOCALES) });

/** Chooses the interface language: a cookie for everyone, plus the account (used for emails) when signed in. */
export const PUT = handle(async (req) => {
  const { locale } = body.parse(await readJson(req));
  // A language still behind its flag cannot be chosen yet.
  if (!(await enabledLocales()).includes(locale)) throw new AppError("FEATURE_DISABLED", "This feature is temporarily unavailable.");
  (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", maxAge: 365 * 86_400, sameSite: "lax" });
  const user = await getCurrentUser();
  if (user) await prisma.user.update({ where: { id: user.id }, data: { locale } });
  return Response.json({ locale });
});
