import { requireSuperAdmin } from "@/server/auth";
import { handle } from "@/server/http";
import { listNewsletters, newsletterEdit, renderNewsletter, saveNewsletter } from "@/server/newsletter";
import { BROADCAST_BODY_MAX_BYTES, readJson } from "@/server/request-body";

/** The latest weekly newsletters (drafts with their rendered email), how many members one reaches, whether sending is on. Super admin only. */
export const GET = handle(async () => {
  await requireSuperAdmin();
  const data = await listNewsletters();
  return Response.json({ ...data, newsletters: data.newsletters.map((n) => ({ ...n, html: renderNewsletter(n) })) });
});

/** Saves the super admin's edits of a draft (subject, intro, outro and the full list of items). */
export const PUT = handle(async (req) => {
  await requireSuperAdmin();
  const n = await saveNewsletter(newsletterEdit.parse(await readJson(req, BROADCAST_BODY_MAX_BYTES)));
  return Response.json({ week: n.week, updatedAt: n.updatedAt });
});
