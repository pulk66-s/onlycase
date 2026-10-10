import { requireUser } from "@/server/auth";
import { searchCreators } from "@/server/creator";
import { handle } from "@/server/http";

export const GET = handle(async (req) => {
  await requireUser();
  return Response.json({ creators: await searchCreators(new URL(req.url).searchParams.get("q") ?? "") });
});
