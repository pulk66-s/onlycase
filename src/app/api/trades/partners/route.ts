import { requireUser } from "@/server/auth";
import { AppError } from "@/server/errors";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { findPartners } from "@/server/trades";

/** Members I can trade with in a collection (`?series=slug`), best matches first. */
export const GET = handle(async (req) => {
  await requireFlag("trading");
  const user = await requireUser();
  const series = new URL(req.url).searchParams.get("series");
  if (!series) throw new AppError("INVALID_INPUT", "Choose a collection.");
  return Response.json(await findPartners(user.id, series));
});
