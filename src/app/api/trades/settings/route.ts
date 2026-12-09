import { z } from "zod";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { setTradingOptIn } from "@/server/trades";
import { readJson } from "@/server/request-body";

const body = z.object({ optIn: z.boolean() });

/** Turns trading on or off for my account. Turning it off is always allowed, even while the feature is switched off. */
export const PUT = handle(async (req) => {
  const user = await requireUser();
  const { optIn } = body.parse(await readJson(req));
  if (optIn) await requireFlag("trading");
  await setTradingOptIn(user.id, optIn);
  return Response.json({ optedIn: optIn });
});
