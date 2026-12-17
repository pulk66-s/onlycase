import { startAgeVerification } from "@/server/age-verification";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { requestLocale } from "@/server/locales";

/** Starts the member's age verification: the browser is then sent to the provider's page (`url`). */
export const POST = handle(async (req) => {
  const user = await requireUser();
  return Response.json(await startAgeVerification(user.id, await requestLocale(req)));
});
