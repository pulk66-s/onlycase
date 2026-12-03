import { cookies } from "next/headers";
import { z } from "zod";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { limitIp, rateLimit } from "@/server/ratelimit";
import { REFERRAL_COOKIE, REFERRAL_COOKIE_DAYS, referrerByCode } from "@/server/referrals";
import { readJson } from "@/server/request-body";

const body = z.object({ code: z.string().max(32) });

/**
 * A visitor opened a referral link (/?ref=CODE): the code is kept in a cookie until they create their account (or request beta
 * access), whichever way they sign up. Returns who invited them, for the sign-up screen.
 */
export const POST = handle(async (req) => {
  await rateLimit(`referral-visit:${limitIp(req)}`, 30, 3_600_000);
  const { code } = body.parse(await readJson(req));
  const referrer = await referrerByCode(code);
  if (!referrer) throw new AppError("NOT_FOUND");
  (await cookies()).set(REFERRAL_COOKIE, code.trim().toUpperCase(), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api", maxAge: REFERRAL_COOKIE_DAYS * 86_400,
  });
  return Response.json({ username: referrer.username });
});
