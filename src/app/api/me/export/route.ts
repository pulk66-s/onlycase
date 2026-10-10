import { requireUser } from "@/server/auth";
import { handle } from "@/server/http";
import { exportUserData } from "@/server/profile";

export const GET = handle(async () => {
  const user = await requireUser();
  return new Response(JSON.stringify(await exportUserData(user.id), null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="onlycase-mes-donnees.json"',
      "Cache-Control": "private, no-store",
    },
  });
});
