import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { searchInvoices } from "@/server/invoices";
import { endOfDay, listParams, queryOf } from "@/server/list-query";

export const GET = handle(async (req) => {
  const user = await requireUser();
  const p = listParams.extend({ min: z.coerce.number().min(0).optional(), max: z.coerce.number().min(0).optional() }).parse(queryOf(req));
  return Response.json(await searchInvoices(user.id, {
    ...p, to: endOfDay(p.to),
    minCents: p.min !== undefined ? Math.round(p.min * 100) : undefined,
    maxCents: p.max !== undefined ? Math.round(p.max * 100) : undefined,
  }));
});
