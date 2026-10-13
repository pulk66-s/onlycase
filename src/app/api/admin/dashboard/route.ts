import { adminDashboard } from "@/server/admin-dashboard";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";

export const GET = handle(async () => {
  await requireAdmin();
  return Response.json(await adminDashboard());
});
