import { createDevAccount } from "@/server/accounts";
import { startSession } from "@/server/auth";
import { handle } from "@/server/http";
import { devLinksEnabled } from "@/server/mail";

/** Développement uniquement (MAIL_DEV_LINKS=1) : crée un compte de test déjà vérifié et connecte directement. */
export const POST = handle(async () => {
  if (!devLinksEnabled()) return new Response(null, { status: 404 });
  const user = await createDevAccount();
  await startSession(user.id);
  return Response.json({ ok: true, email: user.email });
});
