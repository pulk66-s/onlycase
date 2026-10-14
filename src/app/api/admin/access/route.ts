import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { listAccessRequests } from "@/server/beta";
import { handle } from "@/server/http";

const status = z.enum(["PENDING", "APPROVED", "REJECTED"]);

/** Beta access requests, by status (`?status=PENDING` by default). */
export const GET = handle(async (req) => {
  await requireAdmin();
  const s = status.parse(new URL(req.url).searchParams.get("status") ?? "PENDING");
  return Response.json({ requests: await listAccessRequests(s) });
});
