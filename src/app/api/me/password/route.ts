import { z } from "zod";
import { requireUser, startSession } from "@/server/auth";
import { handle } from "@/server/http";
import { changePassword } from "@/server/profile";
import { rateLimit } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";

const body = z.object({ current: z.string().max(200).optional(), password: z.string().min(1).max(200) });

export const PUT = handle(async (req) => {
  const user = await requireUser();
  await rateLimit(`password:${user.id}`, 10, 3_600_000);
  await changePassword(user.id, body.parse(await readJson(req)));
  await startSession(user.id, req); // every session was revoked: keep this device signed in
  return Response.json({ ok: true });
});
