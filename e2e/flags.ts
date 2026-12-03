import "dotenv/config";
import { expect, type APIRequestContext } from "@playwright/test";
import { Client } from "pg";
import { E2E_FLAGS, type E2EFlag } from "./run";

/**
 * Test-only switch of a feature flag, for the journeys of e2e/flags.spec.ts: the row an admin's switch writes (FeatureFlag,
 * src/server/flags.ts `setFlag`), written straight into the test database from the Playwright process. Not an endpoint: nothing
 * in the app can call it, and it refuses to run unless every one of these holds:
 * - the server under test is on this machine (E2E_BASE_URL on 127.0.0.1 or localhost);
 * - NODE_ENV is not production in the test process;
 * - the database is an e2e one: it holds the e2e seed's creator, which only e2e/seed.ts creates (and the seed itself refuses a
 *   production environment).
 * A journey switches its flag on, then deletes the row again (back to the default, as on a fresh install).
 *
 * Propagation: the server re-reads the flags at most every TTL_MS (3 s, src/server/flags.ts), in each module instance that
 * reads them. `waitForFlag` therefore waits until /api/flags shows the new value AND the TTL has run out since the write, so no
 * cached copy anywhere in the server can still hold the old value. That is the switch's own production contract (« within
 * seconds on every instance »), not a test-only shortcut, and it needs no change to the app.
 */
const FLAG_TTL_MS = 3_000;
const E2E_MARKER = "studio@e2e.onlycase.test";

let checked: Promise<void> | null = null;
async function db<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    checked ??= (async () => {
      const host = new URL(process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").hostname;
      if (host !== "127.0.0.1" && host !== "localhost") throw new Error(`e2e flags: refusing to switch flags for ${host}`);
      if (process.env.NODE_ENV === "production") throw new Error("e2e flags: refusing to run with NODE_ENV=production");
      const { rowCount } = await client.query(`SELECT 1 FROM "User" WHERE "email" = $1`, [E2E_MARKER]);
      if (!rowCount) throw new Error("e2e flags: this database was not seeded by e2e/seed.ts, refusing to touch its flags");
    })();
    await checked;
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** When the last write happened: no server cache is older than this plus the TTL. */
let lastWrite = 0;

/** Switches `key` on (as an admin would), in the test database only. */
export async function enableFlag(key: E2EFlag) {
  await db((c) => c.query(
    `INSERT INTO "FeatureFlag" ("key", "enabled", "updatedAt") VALUES ($1, true, now())
     ON CONFLICT ("key") DO UPDATE SET "enabled" = true, "updatedAt" = now()`, [key]));
  lastWrite = Date.now();
}

/** Back to the default: the row is deleted, as on a fresh install. */
export async function resetFlags(keys: readonly E2EFlag[] = E2E_FLAGS) {
  await db((c) => c.query(`DELETE FROM "FeatureFlag" WHERE "key" = ANY($1)`, [keys]));
  lastWrite = Date.now();
}

/** The browser error rows (flag clientErrors) of today with this message, read from the test database. */
export async function clientErrorRows(message: string) {
  const { rows } = await db((c) => c.query<{ count: number; path: string; browser: string; frames: string[]; signedInCount: number }>(
    `SELECT "count", "path", "browser", "frames", "signedInCount" FROM "ClientError" WHERE "message" = $1 AND "day" = (now() AT TIME ZONE 'UTC')::date`, [message]));
  return rows;
}

/** Waits until the server serves these flag values everywhere (see the propagation note above). */
export async function waitForFlags(request: APIRequestContext, expected: Partial<Record<E2EFlag, boolean>>) {
  const freshAt = lastWrite + FLAG_TTL_MS + 100;
  await expect.poll(async () => {
    const flags = (await (await request.get("/api/flags")).json()) as Record<string, boolean>;
    const served = Object.entries(expected).every(([k, v]) => flags[k] === v);
    return served && Date.now() >= freshAt;
  }, { message: `flags ${JSON.stringify(expected)} served`, intervals: [250], timeout: 15_000 }).toBe(true);
}
