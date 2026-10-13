import { z } from "zod";
import { resetPassword } from "@/server/accounts";
import { handle } from "@/server/http";
import { clientIp, rateLimit } from "@/server/ratelimit";

const body = z.object({ token: z.string().min(10).max(200), password: z.string().min(1).max(200) });

export const POST = handle(async (req) => {
  await rateLimit(`reset-ip:${clientIp(req)}`, 20, 3_600_000);
  const { token, password } = body.parse(await req.json());
  await resetPassword(token, password);
  return Response.json({ ok: true });
});
