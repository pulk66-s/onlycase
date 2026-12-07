import { z } from "zod";
import { localeOfRequest } from "@/i18n/request";
import { getCurrentUser } from "@/server/auth";
import { MAX_EXPLANATION, MAX_LOCATION, MAX_NAME, NOTICE_REASONS, NOTICE_TARGETS, submitNotice } from "@/server/dsa";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { isEnabled } from "@/server/flags";
import { isAppOrigin, limitIp } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";

const body = z.object({
  targetType: z.enum(NOTICE_TARGETS),
  targetId: z.string().trim().min(1).max(200),
  location: z.string().max(MAX_LOCATION).nullish(),
  reason: z.enum(NOTICE_REASONS),
  explanation: z.string().max(MAX_EXPLANATION),
  name: z.string().max(MAX_NAME).nullish(),
  email: z.string().max(254).nullish(),
  goodFaith: z.literal(true, "Confirm that your report is accurate and made in good faith."),
});

/**
 * DSA art. 16: anyone, with or without an account, reports illegal content. No session needed, so the abuse protection is
 * our own Origin (required and equal to APP_URL, not only checked when present) and a rate limit per address (IPv6: per /64).
 */
export const POST = handle(async (req) => {
  // Flag dsa off: the endpoint does not exist.
  if (!(await isEnabled("dsa"))) throw new AppError("NOT_FOUND");
  if (!isAppOrigin(req)) throw new AppError("FORBIDDEN_ORIGIN", "Origin not allowed");
  const b = body.parse(await readJson(req));
  const user = await getCurrentUser();
  return Response.json(await submitNotice(b, { ip: limitIp(req), userId: user?.id ?? null, locale: localeOfRequest(req) }));
});
