import { z } from "zod";

/** Query string shared by the paginated list endpoints (empty values are ignored). */
export const listParams = z.object({
  q: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(5).max(100).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export const queryOf = (req: Request) => Object.fromEntries([...new URL(req.url).searchParams].filter(([, v]) => v !== ""));
/** A `to` date given as a day includes the whole day. */
export const endOfDay = (d?: Date) => (d ? new Date(d.getTime() + 86_400_000 - 1) : undefined);
