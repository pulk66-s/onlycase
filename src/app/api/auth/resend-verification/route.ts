import { z } from "zod";
import { normalizeEmail, resendVerification } from "@/server/accounts";
import { handle } from "@/server/http";
import { limitIp, rateLimit } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";

const body = z.object({ email: z.string().email().max(254) });

export const POST = handle(async (req) => {
  const { email } = body.parse(await readJson(req));
  await rateLimit(`resend-ip:${limitIp(req)}`, 10, 3_600_000);
  await rateLimit(`resend:${normalizeEmail(email)}`, 3, 3_600_000);
  await resendVerification(email);
  return Response.json({ ok: true });
});
