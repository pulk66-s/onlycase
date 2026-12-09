import { cookies } from "next/headers";
import { z } from "zod";
import { normalizeEmail, register } from "@/server/accounts";
import { startSession } from "@/server/auth";
import { clientOf, recordConnection } from "@/server/connection-log";
import { requestLocale } from "@/server/locales";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { limitIp, rateLimit } from "@/server/ratelimit";
import { REFERRAL_COOKIE } from "@/server/referrals";
import { readJson } from "@/server/request-body";

const body = z.object({
  // With an invitation, the invited address is used and this field is ignored.
  email: z.string().email().max(254).or(z.literal("")),
  username: z.string().regex(/^[a-zA-Z0-9_]{3,20}$/, "3 to 20 characters: letters, digits or _"),
  password: z.string().min(1).max(200),
  acceptTerms: z.boolean(),
  adult: z.boolean(),
  inviteToken: z.string().max(200).nullish(),
});

/**
 * Creates the account. Without an invitation, sends the verification link (the response doesn't say whether the email
 * already existed). With a beta invitation, the address is already proven: the account is signed in right away.
 */
export const POST = handle(async (req) => {
  await requireFlag("signups");
  await rateLimit(`register:${limitIp(req)}`, 10, 3_600_000);
  const input = body.parse(await readJson(req));
  // Per address too (a typed address only: an invitation brings its own), before anything tells whether it is known.
  if (!input.inviteToken && input.email) await rateLimit(`register-email:${normalizeEmail(input.email)}`, 5, 3_600_000);
  const referralCode = (await cookies()).get(REFERRAL_COOKIE)?.value ?? null;
  const userId = await register({ ...input, locale: await requestLocale(req), referralCode });
  if (userId) {
    await startSession(userId, req);
    await recordConnection(clientOf(req), { method: "register", success: true, userId });
  }
  return Response.json({ ok: true, signedIn: userId !== null });
});
