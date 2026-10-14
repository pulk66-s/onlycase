import { z } from "zod";
import { requireAdmin } from "@/server/auth";
import { listFeedback } from "@/server/beta";
import { handle } from "@/server/http";

const status = z.enum(["OPEN", "RESOLVED"]);

/** Feedback sent by members (`?status=OPEN` by default). */
export const GET = handle(async (req) => {
  await requireAdmin();
  return Response.json({ feedback: await listFeedback(status.parse(new URL(req.url).searchParams.get("status") ?? "OPEN")) });
});
