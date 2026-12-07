import { z } from "zod";
import { requireUser } from "@/server/auth";
import { decraft, MAX_DECRAFT_ITEMS } from "@/server/decraft";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { rateLimit } from "@/server/ratelimit";
import { readJson } from "@/server/request-body";

const body = z.object({
  items: z.array(z.object({ photoId: z.string().min(1).max(40), count: z.int().min(1).max(MAX_DECRAFT_ITEMS) })).min(1).max(MAX_DECRAFT_ITEMS),
});

/** Decrafts spare copies: `items` lists, per photo, how many copies to turn into shards (the last copy always stays). */
export const POST = handle(async (req) => {
  await requireFlag("decraft");
  const user = await requireUser();
  await rateLimit(`decraft:${user.id}`, 30, 60_000);
  return Response.json(await decraft(user.id, body.parse(await readJson(req)).items));
});
