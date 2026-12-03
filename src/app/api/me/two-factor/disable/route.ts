import { z } from "zod";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { disableTwoFactor, limitCodeAttempts } from "@/server/two-factor";
import { readJson } from "@/server/request-body";

const body = z.object({ code: z.string().min(1).max(40) });

/** Turns two-factor authentication off, with a current code from the app (or a recovery code). */
export const POST = handle(async (req) => {
  await requireFlag("twoFactor");
  const user = await requireUser();
  const { code } = body.parse(await readJson(req));
  await limitCodeAttempts(req, user.id);
  await disableTwoFactor(user.id, code);
  return Response.json({ ok: true });
});
