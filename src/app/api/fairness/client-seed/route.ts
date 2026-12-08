import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { setClientSeed } from "@/server/seeds";
import { readJson } from "@/server/request-body";

const body = z.object({ clientSeed: z.string() });

export const PUT = handle(async (req) => {
  const user = await requireUser();
  const { clientSeed } = body.parse(await readJson(req));
  await setClientSeed(user.id, clientSeed);
  return Response.json({ clientSeed });
});
