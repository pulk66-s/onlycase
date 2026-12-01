import { localeOfRequest } from "@/i18n/server";
import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { startKyc } from "@/server/kyc";

/** Starts the creator's identity verification: the browser is then sent to the provider's page (`url`). */
export const POST = handle(async (req) => {
  await requireFlag("studio");
  const user = await requireUser();
  return Response.json(await startKyc(user.id, localeOfRequest(req)));
});
