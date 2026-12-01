import "dotenv/config";
import { parseArgs } from "node:util";
import { prisma } from "../src/server/db";
import { backfillVideoMetadata } from "../src/server/video-backfill";

const USAGE = `Usage: npm run media:strip-video-metadata -- [--dry-run] [--limit N]
  Strips the metadata (GPS, device, dates, encoder, titles…) of the videos stored before uploads were cleaned.
  Run it as the user that owns STORAGE_DIR (on the server: onlycase). Idempotent: clean files are skipped.`;

async function main() {
  const { values } = parseArgs({ options: { "dry-run": { type: "boolean" }, limit: { type: "string" }, help: { type: "boolean" } } });
  if (values.help) return console.log(USAGE);
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new Error(`--limit must be a positive integer.\n${USAGE}`);
  const summary = await backfillVideoMetadata({ dryRun: values["dry-run"], limit });
  if (summary.failed) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
