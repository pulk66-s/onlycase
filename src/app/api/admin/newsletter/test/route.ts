import { z } from "zod";
import { requireSuperAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { sendNewsletterTest } from "@/server/newsletter";
import { readJson } from "@/server/request-body";

const body = z.object({ week: z.string().max(10) });

/** Sends the newsletter as saved to the super admin's own address. */
export const POST = handle(async (req) => {
  const admin = await requireSuperAdmin();
  await sendNewsletterTest(admin, body.parse(await readJson(req)).week);
  return Response.json({ to: admin.email });
});
