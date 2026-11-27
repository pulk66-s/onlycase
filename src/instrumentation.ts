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

  // Demo members ("bot_…", closed beta): every hour, check them in on the demo creators' pages so their streaks stay live.
  // Does nothing in a database without demo fans; idempotent within a day.
  const { runDemoFans } = await import("./server/demo-fans");
  const fans = () => runDemoFans().catch((e) => console.error("demo fans check-in failed", e));
  setInterval(fans, 60 * 60_000).unref();
  void fans();

  // « Top créateurs »: every 10 minutes, compute the rankings again once 6 h (Paris) has passed. Kept in memory; nothing at
  // start-up (the first request computes them when missing).
  const { refreshTopCreatorsIfDue } = await import("./server/top-creators");
  const top = () => refreshTopCreatorsIfDue().catch((e) => console.error("top creators refresh failed", e));
  setInterval(top, 10 * 60_000).unref();
}
