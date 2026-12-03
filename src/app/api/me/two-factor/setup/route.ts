import { z } from "zod";
import { currentSession, requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";
import { assertReauthenticated, startEnrolment } from "@/server/two-factor";

const body = z.object({ password: z.string().max(200).optional() });

/**
 * Starts the setup of two-factor authentication (flag twoFactor): a new secret, as base32 text and as an otpauth:// URI for the
 * authenticator app. Nothing is on until POST /api/me/two-factor/enable confirms it with a first code. Needs the password (or,
 * without one, a session opened less than 10 minutes ago).
 */
export const POST = handle(async (req) => {
  await requireFlag("twoFactor");
  const user = await requireUser();
  const { password } = body.parse(await readJson(req));
  await rateLimit(`2fa-setup:${user.id}`, 10, 3_600_000);
  await assertReauthenticated(user.id, password, await currentSession());
  return Response.json(await startEnrolment(user));
});
