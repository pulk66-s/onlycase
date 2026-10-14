import { Prisma } from "@/generated/prisma/client";
import { COMPANY } from "@/lib/legal/company";
import { splitVat, vatRateBps } from "@/lib/vat";
import { prisma } from "./db";
import { FREE_PROVIDERS } from "./draw";

export type SellerSnapshot = {
  name: string; form: string; capital: string; registration: string; vat: string; address: string; email: string;
};

const sellerNow = (): SellerSnapshot => ({
  name: COMPANY.legalName, form: COMPANY.form, capital: COMPANY.capital, registration: COMPANY.registration,
  vat: COMPANY.vat, address: COMPANY.address, email: COMPANY.email,
});

/**
 * Issues the invoice of a fulfilled, paid purchase (once: calling it again returns the same invoice). The number comes from a
 * per-year counter incremented in the same transaction, so the sequence never skips even if something fails halfway.
 * Free crafts (shards) and zero-amount purchases have no invoice.
 */
export async function issueInvoice(purchaseId: string) {
  const existing = await prisma.invoice.findUnique({ where: { purchaseId } });
  if (existing) return existing;
  try {
    return await prisma.$transaction(async (tx) => {
      const p = await tx.purchase.findUniqueOrThrow({
        where: { id: purchaseId },
        include: { case: { select: { name: true, series: { select: { title: true } } } }, subscription: { select: { plan: { select: { name: true } } } } },
      });
      if (p.status !== "FULFILLED" || FREE_PROVIDERS.includes(p.provider) || p.amountCents <= 0) return null;
      const issuedAt = new Date();
      const year = issuedAt.getUTCFullYear();
      const [{ last }] = await tx.$queryRaw<{ last: number }[]>`
        INSERT INTO "InvoiceCounter" ("year", "last") VALUES (${year}, 1)
        ON CONFLICT ("year") DO UPDATE SET "last" = "InvoiceCounter"."last" + 1
        RETURNING "last"`;
      const rate = vatRateBps();
      const { netCents, vatCents } = splitVat(p.amountCents, rate);
      return tx.invoice.create({
        data: {
          number: `OC-${year}-${String(last).padStart(6, "0")}`, year, seq: last, purchaseId, userId: p.userId, issuedAt, currency: p.currency,
          vatRateBps: rate, totalCents: p.amountCents, netCents, vatCents,
          description: p.kind === "SUBSCRIPTION" && p.subscription
            ? `${p.subscription.plan.name} · ${p.case.series.title} · ${p.case.name}`
            : `${p.case.series.title} · ${p.case.name}`, quantity: p.quantity, paymentProvider: p.provider,
          customerRef: p.userId.slice(-8).toUpperCase(), seller: sellerNow(),
        },
      });
    });
  } catch (e) {
    // Two requests issuing at the same moment: the other one won, return its invoice.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return prisma.invoice.findUnique({ where: { purchaseId } });
    throw e;
  }
}

export function listInvoices(userId: string) {
  return prisma.invoice.findMany({
    where: { userId },
    orderBy: { issuedAt: "desc" },
    select: { id: true, number: true, issuedAt: true, totalCents: true, currency: true, description: true },
  });
}

export function getInvoice(userId: string, id: string) {
  return prisma.invoice.findFirst({ where: { id, userId } });
}

export type InvoiceQuery = { q?: string; from?: Date; to?: Date; minCents?: number; maxCents?: number; order?: "asc" | "desc"; page?: number; pageSize?: number };

/** Paginated invoices, searchable by number or description, filterable by date and amount. */
export async function searchInvoices(userId: string, query: InvoiceQuery = {}) {
  const pageSize = Math.min(100, Math.max(5, Math.floor(query.pageSize ?? 10)));
  const page = Math.max(1, Math.floor(query.page ?? 1));
  const q = query.q?.trim();
  const where: Prisma.InvoiceWhereInput = {
    userId,
    ...(q && { OR: [{ number: { contains: q, mode: "insensitive" } }, { description: { contains: q, mode: "insensitive" } }] }),
    ...((query.from || query.to) && { issuedAt: { ...(query.from && { gte: query.from }), ...(query.to && { lte: query.to }) } }),
    ...((query.minCents !== undefined || query.maxCents !== undefined) && { totalCents: { ...(query.minCents !== undefined && { gte: query.minCents }), ...(query.maxCents !== undefined && { lte: query.maxCents }) } }),
  };
  const [total, invoices] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({
      where, orderBy: { issuedAt: query.order ?? "desc" }, skip: (page - 1) * pageSize, take: pageSize,
      select: { id: true, number: true, issuedAt: true, totalCents: true, currency: true, description: true },
    }),
  ]);
  return { invoices, total, page, pageSize };
}
