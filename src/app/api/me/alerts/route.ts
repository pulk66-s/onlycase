import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { setSpendAlertEmails } from "@/server/profile";

const body = z.object({ enabled: z.boolean() });

export const PUT = handle(async (req) => {
  const user = await requireUser();
  const { enabled } = body.parse(await req.json());
  await setSpendAlertEmails(user.id, enabled);
  return Response.json({ enabled });
});
