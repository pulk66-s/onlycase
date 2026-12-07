import { after } from "next/server";

/**
 * Work started after the answer is decided and never awaited by the request: an email whose sending (and the token written for
 * it) only happens for a known address must not make the answer slower, or fail it, for that address only — the time and the
 * status would tell an attacker which addresses have an account. A failure is logged, never thrown.
 *
 * The task starts at once. Inside a request it is also handed to Next's `after()`, so a graceful stop (a blue/green switch,
 * src/lib/shutdown.ts) waits for it like for the in-flight requests; outside one (tests, scripts) it simply runs on.
 */
const pending = new Set<Promise<void>>();

export function inBackground(label: string, task: () => Promise<unknown>) {
  const run: Promise<void> = Promise.resolve()
    .then(task)
    .then(() => undefined, (e: unknown) => { console.error(`${label} failed`, e); })
    .finally(() => { pending.delete(run); });
  pending.add(run);
  try {
    after(() => run);
  } catch {
    // Not in a request scope.
  }
}

/** Tests: waits until every task started so far (and the ones they start) has ended. */
export async function settleBackground() {
  while (pending.size) await Promise.all([...pending]);
}
