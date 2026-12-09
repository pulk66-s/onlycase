import { z } from "zod";
import { login, normalizeEmail } from "@/server/accounts";
import { startSession, startTwoFactorChallenge } from "@/server/auth";
import { clientOf, recordConnection, recordPasswordFailure } from "@/server/connection-log";
import { handle } from "@/server/http";
import { alertIfNewDevice } from "@/server/login-alerts";
import { limitIp, rateLimit } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";
import { needsSecondFactor } from "@/server/two-factor";

const body = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) });

export const POST = handle(async (req) => {
  const { email, password } = body.parse(await readJson(req));
  await rateLimit(`login-ip:${limitIp(req)}`, 30, 900_000);
  await rateLimit(`login:${normalizeEmail(email)}`, 8, 900_000);
  const client = clientOf(req);
  const user = await login(email, password).catch(async (e: unknown) => {
    await recordPasswordFailure(client, email, e);
    throw e;
  });
  // Two-factor authentication (flag twoFactor): no session yet, the code step (POST /api/auth/two-factor) opens it.
  if (await needsSecondFactor(user.id)) {
    await startTwoFactorChallenge(user.id, "password");
    return Response.json({ twoFactor: true });
  }
  await startSession(user.id, req);
  // New sign-in alert (flag loginAlerts): checked and emailed after the answer.
  alertIfNewDevice(await recordConnection(client, { method: "password", success: true, userId: user.id }));
  return Response.json({ ok: true });
});
