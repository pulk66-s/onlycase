import { z } from "zod";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { confirmEnrolment, limitCodeAttempts } from "@/server/two-factor";
import { readJson } from "@/server/request-body";

const body = z.object({ code: z.string().min(1).max(40) });

/** Confirms the setup with a first code from the app: two-factor authentication is on; the 10 recovery codes are shown this once. */
export const POST = handle(async (req) => {
  await requireFlag("twoFactor");
  const user = await requireUser();
  const { code } = body.parse(await readJson(req));
  await limitCodeAttempts(req, user.id);
  return Response.json({ recoveryCodes: await confirmEnrolment(user.id, code) });
});
