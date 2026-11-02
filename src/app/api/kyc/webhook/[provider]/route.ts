import { handle } from "@/server/http";
import { handleKycWebhook } from "@/server/kyc";

/** Called by the KYC provider when a verification changes (signed: see the provider's module). */
export const POST = handle(async (req, ctx: RouteContext<"/api/kyc/webhook/[provider]">) => {
  await handleKycWebhook((await ctx.params).provider, await req.text(), req.headers);
  return Response.json({ ok: true });
});
