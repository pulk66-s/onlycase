import "dotenv/config";
import { parseArgs } from "node:util";
import { backfillDemoExif } from "../src/server/demo-exif";

const USAGE = `Usage: npm run media:strip-demo-exif -- [--dry-run] [--limit N]
  Strips the metadata (EXIF, GPS, XMP, IPTC, comments) of the JPEG/PNG/WebP images cached in STORAGE_DIR/_demo-cache
  before downloads were cleaned. Run it as the user that owns STORAGE_DIR (on the server: onlycase). Idempotent.`;

async function main() {
  const { values } = parseArgs({ options: { "dry-run": { type: "boolean" }, limit: { type: "string" }, help: { type: "boolean" } } });
  if (values.help) return console.log(USAGE);
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new Error(`--limit must be a positive integer.\n${USAGE}`);
  const summary = await backfillDemoExif({ dryRun: values["dry-run"], limit });
  if (summary.failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
