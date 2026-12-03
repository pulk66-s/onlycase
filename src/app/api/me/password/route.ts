import { z } from "zod";
import { currentSession, requireUser, startSession } from "@/server/auth";
import { handle } from "@/server/http";
import { changePassword } from "@/server/profile";
import { rateLimit } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";
import { assertFirstPasswordAllowed } from "@/server/two-factor";

const body = z.object({ current: z.string().max(200).optional(), password: z.string().min(1).max(200) });

export const PUT = handle(async (req) => {
  const user = await requireUser();
  await rateLimit(`password:${user.id}`, 10, 3_600_000);
  const input = body.parse(await readJson(req));
  const session = await currentSession();
  // Flag twoFactor: the first password of a Google account needs a recent sign-in (it would unlock the 2FA settings).
  await assertFirstPasswordAllowed(user.id, session);
  await changePassword(user.id, input);
  // Every session was revoked: keep this device signed in, with its two-factor mark (a moderator keeps moderating).
  await startSession(user.id, req, { twoFactor: !!session?.twoFactorAt });
  return Response.json({ ok: true });
});
