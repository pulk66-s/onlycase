import { requestLocale } from "@/server/locales";
import { requireUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { invoiceHtml } from "@/server/invoice-html";
import { getInvoice } from "@/server/invoices";

/** The invoice as a printable page, to its customer only. `?download=1` saves it as a file instead of showing it. */
export const GET = handle(async (req, ctx: RouteContext<"/api/me/invoices/[id]">) => {
  const user = await requireUser();
  const { id } = await ctx.params;
  const inv = await getInvoice(user.id, id);
  if (!inv) throw new AppError("NOT_FOUND");
  const download = new URL(req.url).searchParams.get("download") === "1";
  return new Response(invoiceHtml(inv, await requestLocale(req)), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="invoice-${inv.number}.html"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
