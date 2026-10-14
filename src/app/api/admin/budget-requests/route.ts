import { z } from "zod";
import { requireSuperAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { listBudgetRequests } from "@/server/test-budget";

const status = z.enum(["PENDING", "APPROVED", "REJECTED"]).catch("PENDING");

export const GET = handle(async (req) => {
  await requireSuperAdmin();
  return Response.json({ requests: await listBudgetRequests(status.parse(new URL(req.url).searchParams.get("status"))) });
});
