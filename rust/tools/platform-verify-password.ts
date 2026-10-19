/**
 * Checks password hashes made by the Rust services with Node's `verifyPassword` (src/server/password.ts).
 * Reads `[{ "password": "...", "hash": "..." }, ...]` on stdin, prints `[true, false, ...]`.
 * Used by rust/crates/platform/tests/password.rs.
 */
import { verifyPassword } from "../../src/server/password";

async function main() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const pairs = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { password: string; hash: string }[];
  const results = [];
  for (const { password, hash } of pairs) results.push(await verifyPassword(password, hash));
  process.stdout.write(JSON.stringify(results));
}
void main();
