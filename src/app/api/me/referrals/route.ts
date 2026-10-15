import { requireUser } from "@/server/auth";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { getMyReferrals } from "@/server/referrals";

/** The member's referral link, their referral credits and the accounts created through the link. */
export const GET = handle(async () => {
  await requireFlag("referrals");
  const user = await requireUser();
  return Response.json(await getMyReferrals(user.id));
});
