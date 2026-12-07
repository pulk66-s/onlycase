import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { twoFactorStatus } from "@/server/two-factor";

/** Account settings (flag twoFactor): is two-factor authentication on, recovery codes left, can it be set up, is it required. */
export const GET = handle(async () => {
  await requireFlag("twoFactor");
  const user = await requireUser();
  return Response.json(await twoFactorStatus(user));
});
