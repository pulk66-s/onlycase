import { z } from "zod";
import { deleteAccount } from "@/server/account-deletion";
import { endSession, requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { readOptionalJson } from "@/server/request-body";

const body = z.object({ password: z.string().max(200).optional() });

/** Erases the signed-in account. POST rather than DELETE on /api/me so the confirmation password travels in a body. */
export const POST = handle(async (req) => {
  const user = await requireUser();
  await rateLimit(`delete-account:${user.id}`, 5, 3_600_000);
  const { password } = body.parse(await readOptionalJson(req));
  const { erasureDeferred } = await deleteAccount(user.id, password);
  await endSession();
  // `erasureDeferred`: part of the data is under a legal hold, its erasure waits (GDPR art. 17(3)(b) and (e)).
  return Response.json({ ok: true, erasureDeferred });
});
