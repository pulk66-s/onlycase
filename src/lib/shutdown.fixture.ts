/**
 * Child process of shutdown.test.ts: a minimal stand-in for Next's standalone server. Its SIGTERM handler is registered
 * first and does what start-server does (close the server, wait for the in-flight requests, `process.exit(143)`), then
 * `installShutdown` is layered on it as in instrumentation.ts. Each step is printed on stdout for the test to check.
 */
import http from "node:http";
import { installShutdown } from "./shutdown";

const say = (line: string) => process.stdout.write(`${line}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const server = http.createServer((req, res) => {
  void sleep(200).then(() => {
    res.end("done");
    say("request answered");
  });
});

process.on("SIGTERM", () => {
  say("SIGTERM");
  server.close(() => process.exit(143));
});

const shutdown = installShutdown({
  disconnect: async () => {
    await sleep(50);
    say("disconnect");
  },
  drainMs: 5_000,
  settleMs: 4_000,
  log: { log: () => {}, error: (...a: unknown[]) => say(`error ${a.join(" ")}`) },
});
// A job run that outlives the request: it must finish before the pool closes.
shutdown.every("job", 60_000, () => sleep(1_500).then(() => say("job done")));

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  say(`listening ${typeof address === "object" && address ? address.port : ""}`);
});
