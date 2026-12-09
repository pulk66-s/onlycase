import { z } from "zod";
import { MAX_TIER_LABEL } from "@/lib/rarity";
import { requireUser } from "@/server/auth";
import { setRarities } from "@/server/creator";
import { handle } from "@/server/http";
import { readJson } from "@/server/request-body";

const body = z.object({
  tiers: z.array(z.object({ key: z.string().max(24).optional(), label: z.string().max(MAX_TIER_LABEL), color: z.string().max(7), shards: z.number().int() })).min(2).max(7),
  reassign: z.record(z.string(), z.string()).optional(),
});

/** Replaces a draft collection's rarities (name, color, shards, order). */
export const PUT = handle(async (req, ctx: RouteContext<"/api/creator/series/[id]/rarities">) => {
  const user = await requireUser();
  const b = body.parse(await readJson(req));
  return Response.json(await setRarities(user.id, (await ctx.params).id, b.tiers, b.reassign));
});
