import { z } from "zod";
import { listAccessRequests } from "@/server/access-requests";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";

const status = z.enum(["PENDING", "APPROVED", "REJECTED"]).catch("PENDING");

export const GET = handle(async (req) => {
  await requireAdmin();
  return Response.json({ requests: await listAccessRequests(status.parse(new URL(req.url).searchParams.get("status"))) });
});
