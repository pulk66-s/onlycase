import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { refreshKyc } from "@/server/kyc";

/** Back from the provider's page: reads the outcome of the pending verification without waiting for the webhook. */
export const POST = handle(async () => {
  await requireFlag("studio");
  const user = await requireUser();
  return Response.json(await refreshKyc(user.id));
});
