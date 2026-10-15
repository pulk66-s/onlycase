import { inviteOnly } from "@/server/access-requests";
import { googleConfigured } from "@/server/google";
import { devLinksEnabled } from "@/server/mail";

export async function GET() {
  return Response.json({ google: googleConfigured(), devMail: devLinksEnabled(), inviteOnly: await inviteOnly() });
}
