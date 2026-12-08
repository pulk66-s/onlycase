import { z } from "zod";
import { authenticateBearer } from "@/server/api-tokens";
import { requireUser } from "@/server/auth";
import { clientOf } from "@/server/connection-log";
import { AppError } from "@/server/errors";
import { createFeatureRequest, featureRequestFeed, listFeatureRequests, MAX_ATTACHMENTS, MAX_DESCRIPTION, MAX_TITLE, MAX_TOTAL_BYTES } from "@/server/feature-requests";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { mayModerate } from "@/server/super-admin";
import { MULTIPART_ENVELOPE_BYTES, readUploadForm } from "@/server/upload-body";

const since = z.coerce.date();
const fields = z.object({ title: z.string().max(MAX_TITLE), description: z.string().max(MAX_DESCRIPTION) });

/**
 * The board: every request, its status and the admin's answer. Admins still see it while the feature is off.
 * With `Authorization: Bearer oc_pat_…` (admin:read) and `?since=<ISO date>`: the feed an outside tool polls
 * (see featureRequestFeed); the session cookie is not used then.
 */
export const GET = handle(async (req) => {
  const authorization = req.headers.get("authorization");
  if (authorization) {
    const caller = await authenticateBearer(authorization, clientOf(req));
    await rateLimit(`feature-feed:${caller.tokenId}`, 60, 60_000);
    // `items`, the shape my_world's poller reads (packages/api/modules/feedback/feature_requests.tr).
    return Response.json({ items: await featureRequestFeed(caller, since.parse(new URL(req.url).searchParams.get("since") ?? 0)) });
  }
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  return Response.json({ requests: await listFeatureRequests(user) });
});

/**
 * A member suggests a feature (multipart: `title`, `description`, and up to 8 `files`: images or zips). The admin is emailed.
 * A body larger than every file together may weigh (50 MB) is refused before it is buffered.
 */
export const POST = handle(async (req) => {
  await requireFlag("featureRequests");
  const user = await requireUser();
  await rateLimit(`feature-request:${user.id}`, 10, 3_600_000);
  const form = await readUploadForm(req, MAX_TOTAL_BYTES + MULTIPART_ENVELOPE_BYTES, () => new AppError("INVALID_INPUT", "Attachments are too large (50 MB in total)."));
  const { title, description } = fields.parse({ title: form.get("title"), description: form.get("description") });
  const uploads = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (uploads.length > MAX_ATTACHMENTS) throw new AppError("INVALID_INPUT", "At most {max} files.", { max: MAX_ATTACHMENTS });
  const files = await Promise.all(uploads.map(async (f) => ({ name: f.name, data: Buffer.from(await f.arrayBuffer()) })));
  return Response.json(await createFeatureRequest(user.id, { title, description }, files));
});
