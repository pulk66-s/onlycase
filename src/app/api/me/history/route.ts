import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { endOfDay, listParams, queryOf } from "@/server/list-query";
import { searchHistory } from "@/server/profile";

export const GET = handle(async (req) => {
  const user = await requireUser();
  const p = listParams.extend({ onlyNew: z.enum(["1"]).optional(), bundle: z.enum(["1"]).optional() }).parse(queryOf(req));
  return Response.json(await searchHistory(user.id, { ...p, to: endOfDay(p.to), onlyNew: p.onlyNew === "1", bundle: p.bundle === "1" }));
});
