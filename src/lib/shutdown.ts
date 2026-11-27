/**
 * Graceful stop on SIGTERM / SIGINT (systemd stop or restart, Ctrl+C), layered on Next's own handler rather than
 * replacing it.
 *
 * Next's start-server (`next start` and the standalone server.js) already handles both signals: it stops accepting
 * connections, waits for the in-flight requests and the pending `after()` callbacks, then calls `process.exit(143)`
 * (SIGTERM) or `process.exit(130)` (SIGINT). The code is fixed and systemd counts it as a failure. Setting
 * NEXT_MANUAL_SIG_HANDLE would turn that handler off and lose the `after()` flush, which the broadcasts rely on. So this
 * module only adds what Next doesn't do:
 *
 * - on the signal, the periodic jobs stop (no new run starts) and `isStopping()` turns true for long background work;
 * - once Next has drained and calls `process.exit`, the running jobs get a moment to finish, the database pool is
 *   closed, and the process exits 0 instead of 128 + signal;
 * - if the drain lasts longer than `drainMs` (a request that hangs), the same close-down runs anyway, before systemd's
 *   stop timeout would SIGKILL the process.
 */

type Exit = (code?: number | string | null) => never;
type Proc = {
  on(event: "SIGTERM" | "SIGINT", listener: (signal: NodeJS.Signals) => void): unknown;
  exit: Exit;
  exitCode?: number | string | null;
};
type Log = Pick<Console, "log" | "error">;

export type ShutdownOptions = {
  /** Closes the database pool (`prisma.$disconnect()`). */
  disconnect: () => Promise<unknown>;
  /** How long Next may drain the in-flight requests before the process stops anyway. */
  drainMs?: number;
  /** How long, once drained, the running jobs and the disconnect may take together. */
  settleMs?: number;
  proc?: Proc;
  log?: Log;
};

export type Shutdown = {
  /** Runs `job` now, then every `ms` (a tick is skipped while the previous run goes on), until shutdown. An error is logged as "<name> failed". */
  every(name: string, ms: number, job: () => Promise<unknown>): void;
  readonly stopping: boolean;
  /** What the signal listeners call; exposed for tests. */
  begin(signal: NodeJS.Signals): void;
};

/** Exit codes Next uses after its own graceful stop (128 + SIGINT, 128 + SIGTERM). */
const SIGNAL_EXITS = new Set([130, 143]);

/** Shared through globalThis: the route handlers and instrumentation.ts are separate bundles, each with its own module copy. */
const STOPPING = Symbol.for("onlycase.shutdown.stopping");
const flags = globalThis as unknown as Record<symbol, boolean | undefined>;

/** True once SIGTERM / SIGINT came: long background work (a broadcast) stops at its next step and resumes after the restart. */
export const isStopping = () => flags[STOPPING] === true;

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });

export function installShutdown({
  disconnect,
  drainMs = 15_000,
  settleMs = 2_000,
  proc = process as unknown as Proc,
  log = console,
}: ShutdownOptions): Shutdown {
  const timers = new Set<ReturnType<typeof setInterval>>();
  const running = new Set<Promise<unknown>>();
  const realExit = proc.exit.bind(proc) as Exit;
  let stopping = false;
  let finishing = false;

  const finish = async (code: number) => {
    if (finishing) return;
    finishing = true;
    const settled = (async () => {
      await Promise.allSettled([...running]);
      // Promise.resolve().then: a synchronous throw becomes a logged rejection too.
      await Promise.resolve().then(disconnect).catch((e) => log.error("database disconnect failed", e));
    })();
    await Promise.race([settled, wait(settleMs)]);
    realExit(code);
  };

  const begin = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    flags[STOPPING] = true;
    log.log(`${signal}: stopping (draining requests, up to ${drainMs / 1000} s)`);
    for (const t of timers) clearInterval(t);
    timers.clear();
    // Next exits once drained: close down first, then exit 0 (any other code, e.g. a crash, is kept).
    proc.exit = ((code?: number | string | null) => {
      // exit() with no code means process.exitCode, as in Node.
      const c = code ?? proc.exitCode ?? 0;
      const n = typeof c === "number" ? c : Number(c) || 0;
      void finish(SIGNAL_EXITS.has(n) ? 0 : n);
    }) as Exit;
    // Unref'd: the open connections keep the process alive while Next drains, not this timer.
    setTimeout(() => {
      log.error(`still draining after ${drainMs / 1000} s: stopping anyway`);
      void finish(0);
    }, drainMs).unref?.();
  };

  proc.on("SIGTERM", begin);
  proc.on("SIGINT", begin);

  return {
    every(name, ms, job) {
      if (stopping) return;
      let inFlight = false;
      const run = () => {
        // A tick while the previous run is still going is skipped, as the Rust loop does: runs never overlap.
        if (stopping || inFlight) return;
        inFlight = true;
        const p = job()
          .catch((e) => log.error(`${name} failed`, e))
          .finally(() => {
            inFlight = false;
            running.delete(p);
          });
        running.add(p);
      };
      const t = setInterval(run, ms);
      t.unref?.();
      timers.add(t);
      run();
    },
    get stopping() {
      return stopping;
    },
    begin,
  };
}
