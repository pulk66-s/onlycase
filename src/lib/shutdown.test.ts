import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installShutdown } from "./shutdown";

/** A stand-in for `process`: records the signal listeners and the exit code. */
function fakeProcess() {
  const listeners: Record<string, (s: NodeJS.Signals) => void> = {};
  const exits: (number | string | null | undefined)[] = [];
  const proc = {
    on: (event: string, l: (s: NodeJS.Signals) => void) => {
      listeners[event] = l;
    },
    exit: ((code?: number | string | null) => {
      exits.push(code);
    }) as (code?: number | string | null) => never,
  };
  return { proc, exits, signal: (s: NodeJS.Signals) => listeners[s](s) };
}

const log = { log: vi.fn(), error: vi.fn() };

describe("graceful shutdown", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("runs a job right away and then on its interval, and stops it on SIGTERM", async () => {
    const { proc, signal } = fakeProcess();
    const s = installShutdown({ disconnect: async () => {}, proc, log });
    const job = vi.fn(async () => {});
    s.every("job", 1000, job);
    expect(job).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(job).toHaveBeenCalledTimes(3);

    signal("SIGTERM");
    expect(s.stopping).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(job).toHaveBeenCalledTimes(3);
    // No new job once stopping.
    s.every("late", 1000, job);
    expect(job).toHaveBeenCalledTimes(3);
  });

  it("logs a failing job and keeps its interval", async () => {
    const { proc } = fakeProcess();
    const s = installShutdown({ disconnect: async () => {}, proc, log });
    const job = vi.fn(async () => {
      throw new Error("boom");
    });
    s.every("renewals", 1000, job);
    await vi.advanceTimersByTimeAsync(1000);
    expect(job).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledWith("renewals failed", expect.any(Error));
  });

  it("turns Next's exit(143) after the drain into: wait for the running job, disconnect, exit 0", async () => {
    const { proc, exits, signal } = fakeProcess();
    const order: string[] = [];
    const s = installShutdown({ disconnect: async () => void order.push("disconnect"), proc, log });
    let release!: () => void;
    s.every("job", 60_000, () => new Promise<void>((r) => (release = r)).then(() => void order.push("job done")));

    signal("SIGTERM");
    signal("SIGTERM"); // duplicate signals are ignored
    expect(exits).toEqual([]); // nothing exits before Next has drained
    proc.exit(143); // Next, once its server is closed
    await vi.advanceTimersByTimeAsync(100);
    expect(exits).toEqual([]); // still waiting for the job
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["job done", "disconnect"]);
    expect(exits).toEqual([0]);
    proc.exit(143); // a second exit call does not exit twice
    await vi.advanceTimersByTimeAsync(5000);
    expect(exits).toEqual([0]);
  });

  it("maps SIGINT's 130 to 0 and keeps any other code", async () => {
    const a = fakeProcess();
    installShutdown({ disconnect: async () => {}, proc: a.proc, log });
    a.signal("SIGINT");
    a.proc.exit(130);
    await vi.advanceTimersByTimeAsync(0);
    expect(a.exits).toEqual([0]);

    const b = fakeProcess();
    installShutdown({ disconnect: async () => {}, proc: b.proc, log });
    b.signal("SIGTERM");
    b.proc.exit(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(b.exits).toEqual([1]);
  });

  it("leaves process.exit alone when no signal came", () => {
    const { proc, exits } = fakeProcess();
    installShutdown({ disconnect: async () => {}, proc, log });
    proc.exit(1);
    expect(exits).toEqual([1]);
  });

  it("stops anyway after the drain timeout, and a hanging disconnect cannot hold it", async () => {
    const { proc, exits, signal } = fakeProcess();
    installShutdown({ disconnect: () => new Promise(() => {}), drainMs: 10_000, settleMs: 2_000, proc, log });
    signal("SIGTERM");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(log.error).toHaveBeenCalledWith("still draining after 10 s: stopping anyway");
    await vi.advanceTimersByTimeAsync(1_999);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(exits).toEqual([0]); // 12 s in all, under systemd's TimeoutStopSec=20
  });

  it("logs a failing disconnect and still exits 0", async () => {
    const { proc, exits, signal } = fakeProcess();
    installShutdown({ disconnect: async () => Promise.reject(new Error("pool")), proc, log });
    signal("SIGTERM");
    proc.exit(143);
    await vi.advanceTimersByTimeAsync(0);
    expect(log.error).toHaveBeenCalledWith("database disconnect failed", expect.any(Error));
    expect(exits).toEqual([0]);
  });
});
