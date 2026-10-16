import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { setPublicPage } from "@/server/public-creators";

const body = z.object({ enabled: z.boolean() });

/** Shows or hides the creator's public web page (/creators/<handle>). */
export const PUT = handle(async (req) => {
  const user = await requireUser();
  const { enabled } = body.parse(await req.json());
  await setPublicPage(user.id, enabled);
  return Response.json({ ok: true });
});
