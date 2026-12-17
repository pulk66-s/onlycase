/**
 * Every error Next catches while serving a request (render, route handler, server action, proxy). Next's own `⨯` line
 * carries no URL, so the monitor's journal_errors mail cannot say which page failed; this line, printed next to it, does.
 * Path only (the query string can hold tokens), no header, no body. No `⨯` in it: the monitor counts Next's line, not
 * this one twice. `renderType` dynamic-resume and `revalidateReason` tell a PPR resume or a background regeneration apart.
 */
export function onRequestError(
  error: unknown,
  request: { path: string; method: string },
  context: { routePath: string; routeType: string; renderType?: string; revalidateReason?: string },
) {
  const path = request.path.split("?")[0];
  const name = error instanceof Error ? error.name : typeof error;
  const digest = typeof error === "object" && error !== null && "digest" in error ? ` digest=${String(error.digest)}` : "";
  const extra = [context.renderType, context.revalidateReason && `revalidate:${context.revalidateReason}`].filter(Boolean).join(" ");
  console.error(`[request-error] ${request.method} ${path} (${context.routeType} ${context.routePath}${extra ? ` ${extra}` : ""}) ${name}${digest}`);
}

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

  // Private media: say it once when the grace period is unreadable or suspiciously long.
  const { mediaGraceWarning } = await import("./server/media-url");
  const graceWarning = mediaGraceWarning();
  if (graceWarning) console.warn(graceWarning);

  // Model releases: a missing or weak key, a skipped previous key, releases wrapped by a key nobody configured (ids only).
  const { reportKeyring } = await import("./server/model-releases");
  await reportKeyring().catch((e) => console.error("model release key check failed", e));

  // Identity of closed accounts (flag retainDeletedIdentity): every hour (and at start), an `[identity-retention]` error line
  // while the flag is on and IDENTITY_RETENTION_KEY is missing or invalid (the journal_errors monitor check counts it).
  const { reportIdentityRetentionKey } = await import("./server/identity-retention");
  shutdown.every("identity retention key check", 60 * 60_000, () => reportIdentityRetentionKey());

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

  // Retention purge (docs/RETENTION.md): every day (and once at start), delete what is kept past its period. With the
  // `retentionPurge` flag off it is a dry run that only logs the counts. Idempotent; several instances can run it.
  const { runDailyRetention } = await import("./server/retention");
  shutdown.every("retention purge", 24 * 60 * 60_000, () => runDailyRetention());

  // Weekly newsletter (flag `newsletter`): every 15 minutes, draft last week's once it is over and, on Monday from 10:00
  // (Paris), email the super admin once that it is ready to review. Nothing goes to the members until they send it.
  const { runWeeklyNewsletter } = await import("./server/newsletter");
  shutdown.every("weekly newsletter", 15 * 60_000, () => runWeeklyNewsletter());

  // « Top créateurs »: every 10 minutes, compute the rankings again once 6 h (Paris) has passed. Kept in memory; nothing
  // right after start-up (not due yet: the first request computes them when missing).
  const { refreshTopCreatorsIfDue } = await import("./server/top-creators");
  shutdown.every("top creators refresh", 10 * 60_000, () => refreshTopCreatorsIfDue());
}
