/** Runs once when the server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { demoteOtherAdmins } = await import("./server/super-admin");
  const demoted = await demoteOtherAdmins();
  if (demoted > 0) console.log(`SUPER_ADMIN_EMAIL is set: ${demoted} other moderator account(s) demoted.`);

  // Private media: say it once when the grace period is unreadable or suspiciously long.
  const { mediaGraceWarning } = await import("./server/media-url");
  const graceWarning = mediaGraceWarning();
  if (graceWarning) console.warn(graceWarning);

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

  // Retention purge (docs/RETENTION.md): every day (and once at start), delete what is kept past its period. With the
  // `retentionPurge` flag off it is a dry run that only logs the counts. Idempotent; several instances can run it.
  const { runDailyRetention } = await import("./server/retention");
  const purge = () => runDailyRetention().catch((e) => console.error("retention purge failed", e));
  setInterval(purge, 24 * 60 * 60_000).unref();
  void purge();
}
