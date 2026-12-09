import { authenticateBearer, requireAdminWriter } from "@/server/api-tokens";
import { requireSuperAdmin } from "@/server/auth";
import { clientOf } from "@/server/connection-log";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { newsletterContext, newsletterPush, pushNewsletterItems } from "@/server/newsletter";
import { rateLimit } from "@/server/ratelimit";
import { BROADCAST_BODY_MAX_BYTES, readJson } from "@/server/request-body";
import { mayModerate } from "@/server/super-admin";

/**
 * The weekly Claude job (tools/newsletter/weekly-draft.sh, on the owner's computer), with the super admin's token.
 * GET `?week=2026-W50` (default: the last full week), admin:read or admin:write: the period, the flags (state, switches
 * during the week) and the items already in the draft. PUT `{ week?, items }`, admin:write: its items for the draft
 * (drafted first when needed); they replace its previous ones, never what the super admin edited. Nothing is sent.
 */
export const GET = handle(async (req) => {
  const authorization = req.headers.get("authorization");
  if (authorization) {
    const caller = await authenticateBearer(authorization, clientOf(req));
    if (!mayModerate(caller.user) || !caller.scopes.some((s) => s === "admin:read" || s === "admin:write")) throw new AppError("NOT_FOUND");
    await rateLimit(`newsletter-feed:${caller.tokenId}`, 30, 60_000);
  } else {
    await requireSuperAdmin();
  }
  return Response.json(await newsletterContext(new URL(req.url).searchParams.get("week") ?? undefined));
});

export const PUT = handle(async (req) => {
  const user = await requireAdminWriter(req.headers.get("authorization"), requireSuperAdmin, clientOf(req));
  if (!mayModerate(user)) throw new AppError("NOT_FOUND");
  return Response.json(await pushNewsletterItems(newsletterPush.parse(await readJson(req, BROADCAST_BODY_MAX_BYTES))));
});
