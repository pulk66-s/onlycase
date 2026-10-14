import { z } from "zod";
import { localeOfRequest } from "@/i18n/server";
import { requestAccess } from "@/server/beta";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { clientIp, rateLimit } from "@/server/ratelimit";

const body = z.object({ firstName: z.string().max(100), lastName: z.string().max(100), email: z.string().email().max(254) });

/** Private beta: asks for an account. Same answer whatever happens (doesn't reveal who is already a member). */
export const POST = handle(async (req) => {
  await requireFlag("signups");
  await requireFlag("beta");
  await rateLimit(`access-request:${clientIp(req)}`, 5, 3_600_000);
  await requestAccess({ ...body.parse(await req.json()), locale: localeOfRequest(req) });
  return Response.json({ ok: true });
});
