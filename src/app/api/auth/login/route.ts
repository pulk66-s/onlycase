import { z } from "zod";
import { login, normalizeEmail } from "@/server/accounts";
import { startSession } from "@/server/auth";
import { handle } from "@/server/http";
import { clientIp, rateLimit } from "@/server/ratelimit";

const body = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) });

export const POST = handle(async (req) => {
  const { email, password } = body.parse(await req.json());
  await rateLimit(`login-ip:${clientIp(req)}`, 30, 900_000);
  await rateLimit(`login:${normalizeEmail(email)}`, 8, 900_000);
  const user = await login(email, password);
  await startSession(user.id);
  return Response.json({ ok: true });
});
