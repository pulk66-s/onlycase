import { requireUser } from "@/server/auth";
import { listMarketplace } from "@/server/creator";
import { handle } from "@/server/http";

/** All draws on sale, from all creators. */
export const GET = handle(async () => {
  await requireUser();
  return Response.json({ cases: await listMarketplace() });
});
