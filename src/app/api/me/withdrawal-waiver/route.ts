import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { waiveWithdrawal } from "@/server/profile";

export const POST = handle(async () => {
  const user = await requireUser();
  await waiveWithdrawal(user.id);
  return Response.json({ ok: true });
});
