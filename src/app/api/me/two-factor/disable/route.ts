import { z } from "zod";
import { currentSession, requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";
import { assertReauthenticated, disableTwoFactor, limitCodeAttempts } from "@/server/two-factor";

const body = z.object({ code: z.string().min(1).max(40), password: z.string().max(200).optional() });

/** Turns two-factor authentication off: a current code from the app (or a recovery code) AND the password (or a fresh session). */
export const POST = handle(async (req) => {
  await requireFlag("twoFactor");
  const user = await requireUser();
  const { code, password } = body.parse(await readJson(req));
  await limitCodeAttempts(req, user.id);
  await assertReauthenticated(user.id, password, await currentSession());
  await disableTwoFactor(user.id, code);
  return Response.json({ ok: true });
});
