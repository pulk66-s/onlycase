import { refreshAgeVerification } from "@/server/age-verification";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";

/** Back from the provider's page: reads the outcome of the pending age check without waiting for the webhook. */
export const POST = handle(async () => {
  const user = await requireUser();
  return Response.json(await refreshAgeVerification(user.id));
});
