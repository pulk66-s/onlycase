import { z } from "zod";
import { isFlagKey } from "@/lib/flags";
import { requireAdmin } from "@/server/auth";
import { AppError } from "@/server/errors";
import { handle } from "@/server/http";
import { listFlags, setFlag } from "@/server/flags";

export const GET = handle(async () => {
  await requireAdmin();
  return Response.json({ flags: await listFlags() });
});

const body = z.object({ key: z.string(), enabled: z.boolean() });

export const PUT = handle(async (req) => {
  const admin = await requireAdmin();
  const { key, enabled } = body.parse(await req.json());
  if (!isFlagKey(key)) throw new AppError("INVALID_INPUT", "Unknown feature.");
  await setFlag(admin.id, key, enabled);
  return Response.json({ flags: await listFlags() });
});
