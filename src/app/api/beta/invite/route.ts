import { invitation } from "@/server/access-requests";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { clientIp, rateLimit } from "@/server/ratelimit";

/** Who an invitation link is for (the sign-up form shows the invited address). 404 when invalid, used or expired. */
export const GET = handle(async (req) => {
  await rateLimit(`invite-check:${clientIp(req)}`, 30, 900_000);
  const token = new URL(req.url).searchParams.get("token") ?? "";
  const invite = token ? await invitation(token) : null;
  if (!invite) throw new AppError("INVALID_TOKEN", "This invitation is invalid, already used or expired.");
  return Response.json(invite);
});
