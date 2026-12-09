import { requireAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { legalCounts, listTakedowns, PHAROS_URL } from "@/server/legal";
import { requisitionAccess } from "@/server/super-admin";

/**
 * The « Legal » section of the moderation panel: emergency takedowns (any moderator), and whether this moderator may open the
 * register of requisitions and the legal holds (`access.register`; `access.fallback`: SUPER_ADMIN_EMAIL is unset outside
 * production, any ADMIN gets in; `access.missing`: unset in production, nobody gets in).
 */
export const GET = handle(async () => {
  const user = await requireAdmin();
  const access = requisitionAccess(user);
  const [counts, takedowns] = await Promise.all([legalCounts(), listTakedowns()]);
  return Response.json({ access: { register: access.allowed, fallback: access.fallback, missing: access.missing }, counts, takedowns, pharosUrl: PHAROS_URL });
});
