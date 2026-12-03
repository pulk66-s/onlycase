import { cookies } from "next/headers";
import { z } from "zod";
import { MAX_ACCESS_MESSAGE, requestAccess } from "@/server/access-requests";
import { normalizeEmail } from "@/server/accounts";
import { requestLocale } from "@/server/locales";
import { handle } from "@/server/http";
import { limitIp, rateLimit } from "@/server/ratelimit";
import { REFERRAL_COOKIE } from "@/server/referrals";
import { readJson } from "@/server/request-body";

const body = z.object({
  email: z.string().email().max(254),
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  username: z.string().trim().regex(/^[a-zA-Z0-9_]{3,20}$/, "3 to 20 characters: letters, digits or _"),
  creator: z.boolean(),
  message: z.string().max(MAX_ACCESS_MESSAGE).nullish(),
  adult: z.literal(true, "You must be 18 or older."),
});

/** Closed beta: asks for an account. The response is the same whether or not the address is already known. */
export const POST = handle(async (req) => {
  await rateLimit(`request-access:${limitIp(req)}`, 5, 3_600_000);
  const b = body.parse(await readJson(req));
  await rateLimit(`request-access-email:${normalizeEmail(b.email)}`, 3, 3_600_000);
  await requestAccess({ ...b, locale: await requestLocale(req), referralCode: (await cookies()).get(REFERRAL_COOKIE)?.value ?? null });
  return Response.json({ ok: true });
});
