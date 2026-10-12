import { devLinkFor, devLinksEnabled } from "@/server/mail";

/** Development only: returns the latest link emailed to this address. Disabled in production. */
export async function GET(req: Request) {
  if (!devLinksEnabled()) return new Response(null, { status: 404 });
  const email = new URL(req.url).searchParams.get("email") ?? "";
  return Response.json({ link: devLinkFor(email) });
}
