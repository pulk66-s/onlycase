import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { startEnrolment } from "@/server/two-factor";

/**
 * Starts the setup of two-factor authentication (flag twoFactor): a new secret, as base32 text and as an otpauth:// URI for the
 * authenticator app. Nothing is on until POST /api/me/two-factor/enable confirms it with a first code.
 */
export const POST = handle(async () => {
  await requireFlag("twoFactor");
  const user = await requireUser();
  await rateLimit(`2fa-setup:${user.id}`, 10, 3_600_000);
  return Response.json(await startEnrolment(user));
});
