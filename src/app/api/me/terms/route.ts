import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { acceptCurrentTerms } from "@/server/profile";

export const POST = handle(async () => {
  const user = await requireUser();
  await acceptCurrentTerms(user.id);
  return Response.json({ ok: true });
});
