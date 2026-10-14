import { getFlags } from "@/server/flags";

/** Public: the UI reads it to hide what is switched off. Never cached, so a switch shows up on the next poll. */
export async function GET() {
  return Response.json(await getFlags(), { headers: { "Cache-Control": "no-store" } });
}
