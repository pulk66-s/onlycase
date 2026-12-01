import { createDevAccount } from "@/server/accounts";
import { startSession } from "@/server/auth";
import { handle } from "@/server/http";
import { devLinksEnabled } from "@/server/mail";

/** Development only (MAIL_DEV_LINKS=1): creates an already-verified test account and signs in directly. */
export const POST = handle(async (req) => {
  if (!devLinksEnabled()) return new Response(null, { status: 404 });
  const user = await createDevAccount();
  await startSession(user.id, req);
  return Response.json({ ok: true, email: user.email });
});
