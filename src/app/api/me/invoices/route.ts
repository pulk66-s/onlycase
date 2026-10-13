import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { listInvoices } from "@/server/invoices";

export const GET = handle(async () => {
  const user = await requireUser();
  return Response.json({ invoices: await listInvoices(user.id) });
});
