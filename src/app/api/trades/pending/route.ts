import { requireUser } from "@/server/auth";
import { isEnabled } from "@/server/flags";
import { handle } from "@/server/http";
import { pendingTradeCount } from "@/server/trades";

/** Offers waiting for my answer (navigation badge). Zero while trading is switched off. */
export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json({ pending: (await isEnabled("trading")) ? await pendingTradeCount(user.id) : 0 });
});
