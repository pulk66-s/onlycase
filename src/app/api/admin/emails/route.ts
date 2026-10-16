import { requireSuperAdmin } from "@/server/auth";
import { listEmailLog } from "@/server/email-log";
import { handle } from "@/server/http";

/** Who received which email (?q=address or username, ?status=SENT|FAILED, ?before=ISO date for the next page). Super admin only. */
export const GET = handle(async (req) => {
  await requireSuperAdmin();
  const p = new URL(req.url).searchParams;
  const status = p.get("status");
  return Response.json(await listEmailLog({
    q: p.get("q") ?? undefined,
    status: status === "SENT" || status === "FAILED" ? status : undefined,
    before: p.get("before") ?? undefined,
  }));
});
