import { z } from "zod";
import { clearTwoFactorChallenge, startSession, twoFactorChallengeToken } from "@/server/auth";
import { clientOf, failureReason, recordConnection } from "@/server/connection-log";
import { AppError } from "@/server/errors";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { alertIfNewDevice } from "@/server/login-alerts";
import { limitIp, rateLimit } from "@/server/ratelimit";
import { checkSecondFactor, CODE_ATTEMPTS_PER_IP, consumeChallenge, findChallenge, limitAccountCodeAttempts } from "@/server/two-factor";
import { readJson } from "@/server/request-body";

const body = z.object({ code: z.string().min(1).max(40) });

/**
 * Second step of a sign-in with two-factor authentication (flag twoFactor): the code of the authenticator app (or a recovery
 * code) for the pending sign-in of the `oc_2fa` cookie. Accepted: the session opens, the attempt is in the connection log
 * under the first step's method (password or google), marked as passed 2FA. Refused: INVALID_CODE, logged too; limited per
 * account (8 per 15 minutes, 30 per day) and per address.
 */
export const POST = handle(async (req) => {
  await requireFlag("twoFactor");
  const { code } = body.parse(await readJson(req));
  await rateLimit(`2fa-ip:${limitIp(req)}`, CODE_ATTEMPTS_PER_IP, 900_000);
  const challenge = await findChallenge(await twoFactorChallengeToken());
  const client = clientOf(req);
  const method = challenge.method === "google" ? "google" : "password";
  try {
    await limitAccountCodeAttempts(challenge.userId);
    await checkSecondFactor(challenge.userId, code);
  } catch (e) {
    if (!(e instanceof AppError && e.code === "RATE_LIMITED")) await recordConnection(client, { method, success: false, userId: challenge.userId, reason: failureReason(e) });
    throw e;
  }
  await consumeChallenge(challenge.id, challenge.userId);
  await clearTwoFactorChallenge();
  await startSession(challenge.userId, req, { twoFactor: true });
  // New sign-in alert (flag loginAlerts): checked and emailed after the answer.
  alertIfNewDevice(await recordConnection(client, { method, success: true, userId: challenge.userId }), { twoFactor: true });
  return Response.json({ ok: true });
});
