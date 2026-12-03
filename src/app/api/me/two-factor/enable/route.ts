import { z } from "zod";
import { currentSession, requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";
import { assertReauthenticated, confirmEnrolment, limitCodeAttempts } from "@/server/two-factor";

const body = z.object({ code: z.string().min(1).max(40), password: z.string().max(200).optional() });

/**
 * Confirms the setup with a first code from the app (and the password again, or a fresh session without one): two-factor
 * authentication is on, this session counts as passed, every other session is signed out; the 10 recovery codes are shown
 * this once.
 */
export const POST = handle(async (req) => {
  await requireFlag("twoFactor");
  const user = await requireUser();
  const { code, password } = body.parse(await readJson(req));
  await limitCodeAttempts(req, user.id);
  const session = await currentSession();
  await assertReauthenticated(user.id, password, session);
  return Response.json({ recoveryCodes: await confirmEnrolment(user.id, code, session?.id ?? null) });
});
