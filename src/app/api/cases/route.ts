import { requireUser } from "@/server/auth";
import { listMarketplace } from "@/server/creator";
import { handle } from "@/server/http";

/** Tous les tirages en vente, de tous les créateurs. */
export const GET = handle(async () => {
  await requireUser();
  return Response.json({ cases: await listMarketplace() });
});
