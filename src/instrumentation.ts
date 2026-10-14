/** Runs once when the server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { demoteOtherAdmins } = await import("./server/super-admin");
  const demoted = await demoteOtherAdmins();
  if (demoted > 0) console.log(`SUPER_ADMIN_EMAIL is set: ${demoted} other moderator account(s) demoted.`);

  // Subscription renewals: every few minutes, bill (or end) the subscriptions whose period is over. Several instances can run it.
  const { renewDueSubscriptions } = await import("./server/subscriptions");
  const sweep = () => renewDueSubscriptions().catch((e) => console.error("subscription renewals failed", e));
  setInterval(sweep, 5 * 60_000).unref();
  void sweep();
}
