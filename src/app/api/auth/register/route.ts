import { z } from "zod";
import { register } from "@/server/accounts";
import { localeOfRequest } from "@/i18n/server";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { clientIp, rateLimit } from "@/server/ratelimit";

const body = z.object({
  email: z.string().email().max(254),
  username: z.string().regex(/^[a-zA-Z0-9_]{3,20}$/, "3 to 20 characters: letters, digits or _"),
  password: z.string().min(1).max(200),
  acceptTerms: z.boolean(),
  adult: z.boolean(),
});

/** Creates the account and sends the verification link. The response doesn't say whether the email already existed. */
export const POST = handle(async (req) => {
  await requireFlag("signups");
  await rateLimit(`register:${clientIp(req)}`, 10, 3_600_000);
  await register({ ...body.parse(await req.json()), locale: localeOfRequest(req) });
  return Response.json({ ok: true });
});
