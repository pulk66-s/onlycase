import { requireUser } from "@/server/auth";
import { disableCreator } from "@/server/creator";
import { handle } from "@/server/http";

export const POST = handle(async () => {
  const user = await requireUser();
  await disableCreator(user.id);
  return Response.json({ ok: true });
});
