import { z } from "zod";
import { resetPassword } from "@/server/accounts";
import { handle } from "@/server/http";
import { limitIp, rateLimit } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";

const body = z.object({ token: z.string().min(10).max(200), password: z.string().min(1).max(200) });

export const POST = handle(async (req) => {
  await rateLimit(`reset-ip:${limitIp(req)}`, 20, 3_600_000);
  const { token, password } = body.parse(await readJson(req));
  await resetPassword(token, password);
  return Response.json({ ok: true });
});
