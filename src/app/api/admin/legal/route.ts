import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { legalCounts, listTakedowns, PHAROS_URL } from "@/server/legal";
import { requisitionAccess } from "@/server/super-admin";

/**
 * The « Legal » section of the moderation panel: emergency takedowns (any moderator), and whether this moderator may open the
 * register of requisitions and the legal holds (`access.register`; `access.fallback`: SUPER_ADMIN_EMAIL is unset, any ADMIN gets in).
 */
export const GET = handle(async () => {
  const user = await requireAdmin();
  const access = requisitionAccess(user);
  const [counts, takedowns] = await Promise.all([legalCounts(), listTakedowns()]);
  return Response.json({ access: { register: access.allowed, fallback: access.fallback }, counts, takedowns, pharosUrl: PHAROS_URL });
});
