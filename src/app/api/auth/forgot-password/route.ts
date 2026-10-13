import { z } from "zod";
import { normalizeEmail, requestPasswordReset } from "@/server/accounts";
import { handle } from "@/server/http";
import { clientIp, rateLimit } from "@/server/ratelimit";

const body = z.object({ email: z.string().email().max(254) });

export const POST = handle(async (req) => {
  const { email } = body.parse(await req.json());
  await rateLimit(`forgot-ip:${clientIp(req)}`, 10, 3_600_000);
  await rateLimit(`forgot:${normalizeEmail(email)}`, 3, 3_600_000);
  await requestPasswordReset(email);
  return Response.json({ ok: true });
});
