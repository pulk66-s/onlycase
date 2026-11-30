import "dotenv/config";
import { parseArgs } from "node:util";
import { RETENTION_DAYS } from "../src/lib/retention";
import { prisma } from "../src/server/db";
import { isEnabled } from "../src/server/flags";
import { purgeExpiredData } from "../src/server/retention";

const USAGE = `Usage:
  npm run retention:purge -- --dry-run   counts, table by table, what the purge would delete (deletes nothing)
  npm run retention:purge                deletes it, only while the retentionPurge flag is on
  npm run retention:purge -- --force     deletes it even with the flag off (a one-off clean-up)
Periods: src/lib/retention.ts (docs/RETENTION.md).`;

/** The retention purge by hand: the same pass the daily job makes (src/server/retention.ts). */
async function main() {
  const { values } = parseArgs({ options: { "dry-run": { type: "boolean" }, force: { type: "boolean" }, help: { type: "boolean" } } });
  if (values.help) return console.log(USAGE);
  const flag = await isEnabled("retentionPurge");
  const dryRun = values["dry-run"] === true;
  if (!dryRun && !flag && !values.force) throw new Error(`The retentionPurge flag is off: nothing deleted.\n${USAGE}`);

  const { counts, total } = await purgeExpiredData({ dryRun });
  console.log(`\n${dryRun ? "Would delete" : "Deleted"} (flag ${flag ? "on" : "off"}):`);
  for (const [table, n] of Object.entries(counts)) console.log(`  ${table.padEnd(26)} ${String(n).padStart(8)}`);
  console.log(`  ${"total".padEnd(26)} ${String(total).padStart(8)}`);
  console.log(`\nPeriods (days): ${Object.entries(RETENTION_DAYS).map(([k, d]) => `${k} ${d}`).join(", ")}`);
}

main()
  .catch((e) => {
    console.error((e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
