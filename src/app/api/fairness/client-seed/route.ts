import { z } from "zod";
import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { setClientSeed } from "@/server/seeds";

const body = z.object({ clientSeed: z.string() });

export const PUT = handle(async (req) => {
  const user = await requireUser();
  const { clientSeed } = body.parse(await req.json());
  await setClientSeed(user.id, clientSeed);
  return Response.json({ clientSeed });
});
