import { z } from "zod";
import { TIP_IDS } from "@/lib/tips";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { updateTips } from "@/server/tips";
import { readJson } from "@/server/request-body";

/** `seen`: a tip was dismissed; `off`: « Passer les astuces » (true) or the switch of Profile (false); `reset`: « Revoir toutes les astuces ». */
const body = z.object({ seen: z.enum(TIP_IDS).optional(), off: z.boolean().optional(), reset: z.literal(true).optional() });

/** The member's onboarding tips: returns `{ tipsSeen, tipsOff }` once the change is stored. */
export const PUT = handle(async (req) => {
  const user = await requireUser();
  await requireFlag("onboardingTips");
  await rateLimit(`tips:${user.id}`, 120, 3_600_000);
  return Response.json(await updateTips(user.id, body.parse(await readJson(req))));
});
