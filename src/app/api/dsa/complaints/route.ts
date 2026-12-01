import { z } from "zod";
import { MAX_COMPLAINT, submitComplaint } from "@/server/dsa";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { clientIp, ipBucket, isAppOrigin } from "@/server/ratelimit";

const body = z.object({
  kind: z.enum(["s", "n"]),
  id: z.string().min(1).max(100),
  token: z.string().min(1).max(200),
  body: z.string().max(MAX_COMPLAINT),
});

/** DSA art. 20: contests a decision with the link of the statement of reasons (`s`) or of the notifier's e-mail (`n`). No session needed. */
export const POST = handle(async (req) => {
  if (!isAppOrigin(req)) throw new AppError("FORBIDDEN_ORIGIN", "Origin not allowed");
  return Response.json(await submitComplaint(body.parse(await req.json()), { ip: ipBucket(clientIp(req)) }));
});
