import { z } from "zod";
import { requireUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { createFeatureRequest, listFeatureRequests, MAX_ATTACHMENTS, MAX_DESCRIPTION, MAX_TITLE } from "@/server/feature-requests";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { mayModerate } from "@/server/super-admin";

const fields = z.object({ title: z.string().max(MAX_TITLE), description: z.string().max(MAX_DESCRIPTION) });

/** The board: every request, its status and the admin's answer. Admins still see it while the feature is off. */
export const GET = handle(async () => {
  const user = await requireUser();
  if (!mayModerate(user)) await requireFlag("featureRequests");
  return Response.json({ requests: await listFeatureRequests(user) });
});

/** A member suggests a feature (multipart: `title`, `description`, and up to 8 `files`: images or zips). The admin is emailed. */
export const POST = handle(async (req) => {
  await requireFlag("featureRequests");
  const user = await requireUser();
  await rateLimit(`feature-request:${user.id}`, 10, 3_600_000);
  const form = await req.formData();
  const { title, description } = fields.parse({ title: form.get("title"), description: form.get("description") });
  const uploads = form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (uploads.length > MAX_ATTACHMENTS) throw new AppError("INVALID_INPUT", "At most {max} files.", { max: MAX_ATTACHMENTS });
  const files = await Promise.all(uploads.map(async (f) => ({ name: f.name, data: Buffer.from(await f.arrayBuffer()) })));
  return Response.json(await createFeatureRequest(user.id, { title, description }, files));
});
