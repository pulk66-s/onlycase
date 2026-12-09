import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { setNewsletterSubscription } from "@/server/newsletter-unsubscribe";
import { readJson } from "@/server/request-body";

const body = z.object({ enabled: z.boolean() });

/** The profile switch of the weekly newsletter. */
export const PUT = handle(async (req) => {
  const user = await requireUser();
  const { enabled } = body.parse(await readJson(req));
  await setNewsletterSubscription(user.id, enabled);
  return Response.json({ enabled });
});
