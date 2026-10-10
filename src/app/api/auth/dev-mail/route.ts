import { devLinkFor, devLinksEnabled } from "@/server/mail";

/** Développement uniquement : renvoie le dernier lien envoyé par e-mail à cette adresse. Désactivé en production. */
export async function GET(req: Request) {
  if (!devLinksEnabled()) return new Response(null, { status: 404 });
  const email = new URL(req.url).searchParams.get("email") ?? "";
  return Response.json({ link: devLinkFor(email) });
}
