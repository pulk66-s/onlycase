import { endSession } from "@/server/auth";
import { handle } from "@/server/http";

export const POST = handle(async () => {
  await endSession();
  return Response.json({ ok: true });
});
