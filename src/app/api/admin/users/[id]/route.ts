import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { banUser, MAX_NOTE, unbanUser } from "@/server/moderation";
import { readJson } from "@/server/request-body";

const body = z.object({ action: z.enum(["ban", "unban"]), note: z.string().max(MAX_NOTE).nullish() });

export const POST = handle(async (req, ctx: RouteContext<"/api/admin/users/[id]">) => {
  const admin = await requireAdmin();
  const b = body.parse(await readJson(req));
  const { id } = await ctx.params;
  await (b.action === "ban" ? banUser(admin.id, id, b.note) : unbanUser(admin.id, id, b.note));
  return Response.json({ ok: true });
});
