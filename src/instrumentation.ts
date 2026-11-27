/** Runs once when the server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { demoteOtherAdmins } = await import("./server/super-admin");
  const demoted = await demoteOtherAdmins();
  if (demoted > 0) console.log(`SUPER_ADMIN_EMAIL is set: ${demoted} other moderator account(s) demoted.`);

  // SIGTERM / SIGINT: the jobs below stop, Next drains the requests, then the pool closes and the process exits 0.
  const { prisma } = await import("./server/db");
  const { installShutdown } = await import("./lib/shutdown");
  const shutdown = installShutdown({ disconnect: () => prisma.$disconnect() });

  // Subscription renewals: every few minutes, bill (or end) the subscriptions whose period is over. Several instances can run it.
  const { renewDueSubscriptions } = await import("./server/subscriptions");
  shutdown.every("subscription renewals", 5 * 60_000, () => renewDueSubscriptions());

  // Broadcasts cut short by a restart (a deploy stops them between two copies): every minute, finish the idle ones.
  const { resumeBroadcasts } = await import("./server/broadcasts");
  shutdown.every("broadcast resume", 60_000, () => resumeBroadcasts());

  // Demo members ("bot_…", closed beta): every hour, check them in on the demo creators' pages so their streaks stay live.
  // Does nothing in a database without demo fans; idempotent within a day.
  const { runDemoFans } = await import("./server/demo-fans");
  shutdown.every("demo fans check-in", 60 * 60_000, () => runDemoFans());
}
